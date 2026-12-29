-- Pago al recibir: la cuenta de un vendedor que ya no da acceso es otra cosa que «faltan pagos por comparar».
--
--   ordenes_pago.sin_acceso_at, sin_acceso_confirmado_at y acceso_volvio_at (nuevas)
--       La última vez que el procesador no dejó leer ese pago por su cuenta, cuándo se supo que es la cuenta y no la llave
--       de VICINO, y cuándo volvió esa cuenta. Ninguna persona las ve.
--   pagos_anotar_sin_acceso (nueva, del servidor)
--       El trabajador la llama cuando el procesador contesta que esa cuenta no le da acceso. Con una llave equivocada
--       contesta lo mismo por todas: solo se confirma si otra cuenta sí contestó en la misma pasada, o hace poco y
--       después de la última negativa de esta. Sin confirmar, cuenta como cualquier otra que falta por comparar.
--   pagos_por_comparar
--       Las confirmadas siguen en la lista aunque pase su plazo: la cuenta puede volver. Cuando vuelve, 7 días más.
--   pagos_anotar_comparacion
--       Al compararse, la orden deja de estar sin acceso. Lo demás es el cuerpo de 20261231000900.
--   pagos_revisar_latido
--       Las confirmadas ya no cuentan en «faltan pagos por comparar»: sale una alerta `inconsistencia` por vendedor, con
--       su cuenta y cuántas compras son. Atendida, solo sale otra si son más compras, o si la cuenta volvió y dejó de
--       contestar otra vez.
--   pagos_avisar_de_alerta
--       El texto de esa alerta. Lo demás es el cuerpo de 20261231000900.
--
-- ORDEN CON LAS FUNCIONES: da igual cuál sale primero. Con el trabajador de antes nadie anota nada y todo corre como hoy;
-- con el nuevo y sin esta migración, también.
--
-- FRENO. Parte de los cuerpos de 20261231000900. Si el vivo es otro, no aplica nada. Los que deja esta migración también
-- pasan: se puede repetir.
--
-- Sin BEGIN/COMMIT: la transacción la pone quien la aplica.
-- Reversión: docs/rollback/20261231007500_pagos_cuenta_sin_acceso_rollback.sql
-- Prueba: scripts/test-pagos-cuenta-sin-acceso-sql.ts

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v     record;
  v_md5 text;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('public.pagos_revisar_latido()', '8679b85f939fd5210124d03094524f21', '65d8e6a302939c73ab25ae1c7ceaa273'),
      ('public.pagos_avisar_de_alerta()', 'e6488c940d670695e3638494c461e704', 'ea6bfabec5050e7c2f8cd25b612ca379'),
      ('public.pagos_por_comparar()', '6dd169d234db88173647cb8d2bb3123d', '06fa718ed784cbf44b1a14ad2bb4b662'),
      ('public.pagos_anotar_comparacion(uuid, jsonb, jsonb)', 'fb45e34b108ff00739a3265afc04f1bd', '6ad0333f17bfb127e633c80986dbc737'),
      ('public.pagos_anotar_sin_acceso(uuid, boolean)', NULL, 'fdfdbdc6c57dcba0f7a19291fd192faa')
    ) t(funcion, antes, ahora)
  LOOP
    v_md5 := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
               WHERE p.oid = to_regprocedure(v.funcion));
    IF v_md5 IS DISTINCT FROM v.antes AND v_md5 IS DISTINCT FROM v.ahora THEN
      RAISE EXCEPTION 'pagos: el cuerpo vivo de % no es el revisado (md5 %). No se aplica nada.',
        v.funcion, coalesce(v_md5, 'no existe');
    END IF;
  END LOOP;
END
$freno$;

ALTER TABLE public.ordenes_pago
  ADD COLUMN IF NOT EXISTS sin_acceso_at timestamptz,
  ADD COLUMN IF NOT EXISTS sin_acceso_confirmado_at timestamptz,
  ADD COLUMN IF NOT EXISTS acceso_volvio_at timestamptz;

COMMENT ON COLUMN public.ordenes_pago.sin_acceso_at IS
  'Última vez que el procesador no dejó leer su pago porque la cuenta no da acceso. Sin fecha, la cuenta contesta.';
COMMENT ON COLUMN public.ordenes_pago.sin_acceso_confirmado_at IS
  'Cuándo se supo que era la cuenta y no la llave de VICINO. Se quita cuando la cuenta vuelve.';
COMMENT ON COLUMN public.ordenes_pago.acceso_volvio_at IS
  'Cuándo volvió a dar acceso su cuenta, si la orden todavía no se compara.';

-- Los plazos son los de 20261231000900, donde está de dónde sale cada uno. Si la cuenta volvió y el plazo ya había
-- pasado, 7 días para compararse: si en ese tiempo no se pudo por otra cosa, ya no cuenta.
CREATE OR REPLACE FUNCTION public.pagos_por_comparar()
RETURNS TABLE (orden_id uuid, desde timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT t.id, t.desde FROM (
    SELECT o.id, coalesce(o.comparada_at, o.cobrada_at, o.cerrada_at, o.autorizada_at, o.creada_at) AS desde
      FROM public.ordenes_pago o
     WHERE o.pago_externo_id IS NOT NULL
       AND (o.estado = 'en_disputa'
         OR o.id IN (SELECT c.orden_id FROM public.pagos_contracargos c WHERE c.estado = 'abierto')
         OR (o.monto_capturado > 0
             AND coalesce(o.cobrada_at, o.autorizada_at, o.creada_at) > now() - interval '120 days')
         OR (o.monto_reembolsado > 0 AND o.cerrada_at > now() - interval '80 days')
         OR (o.estado IN ('cancelada', 'expirada') AND o.cerrada_at > now() - interval '7 days')
         OR o.sin_acceso_confirmado_at IS NOT NULL
         OR o.acceso_volvio_at > now() - interval '7 days')
    ) t
   WHERE t.desde < now() - interval '1 day';
$$;

-- `p_llave_sirve`: en la misma pasada, con la misma llave, otra cuenta sí contestó. Si contestó en otra pasada, la
-- revisión de cada 5 minutos hace que esta se intente enseguida: por eso media hora alcanza. De antes no sirve, porque
-- la llave pudo fallar, arreglarse y volver a fallar.
CREATE OR REPLACE FUNCTION public.pagos_anotar_sin_acceso(p_orden_id uuid, p_llave_sirve boolean DEFAULT false)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF coalesce((SELECT auth.role()), '') <> 'service_role' THEN
    RAISE EXCEPTION 'canal' USING ERRCODE = '42501', HINT = 'canal_de_servidor';
  END IF;
  UPDATE public.ordenes_pago o
     SET sin_acceso_at = now(),
         sin_acceso_confirmado_at = coalesce(o.sin_acceso_confirmado_at, CASE
           WHEN p_llave_sirve OR EXISTS (
             SELECT 1 FROM public.ordenes_pago c
              WHERE c.proveedor = o.proveedor AND c.cuenta_externa_id <> o.cuenta_externa_id
                AND c.comparada_at > o.sin_acceso_at
                AND c.comparada_at > now() - interval '30 minutes') THEN now() END)
   WHERE o.id = p_orden_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'pagos: orden no disponible' USING ERRCODE = 'PT404', HINT = 'orden_no_disponible';
  END IF;
END
$$;

-- `p_pago` y `p_contracargos` son lo que se acaba de leer y aplicar. Contesta 'inconsistencia' si abrió una alerta.
CREATE OR REPLACE FUNCTION public.pagos_anotar_comparacion(p_orden_id uuid, p_pago jsonb,
  p_contracargos jsonb DEFAULT '[]'::jsonb)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_orden   public.ordenes_pago%ROWTYPE;
  v_perdido bigint;
  v_disputa text;
  v_motivo  text;
  v_detalle jsonb;
BEGIN
  IF coalesce((SELECT auth.role()), '') <> 'service_role' THEN
    RAISE EXCEPTION 'canal' USING ERRCODE = '42501', HINT = 'canal_de_servidor';
  END IF;
  IF NOT public.pagos_pago_valido(p_pago) OR jsonb_typeof(p_contracargos) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'pagos: comparacion invalida' USING ERRCODE = 'PT422', HINT = 'evento_invalido';
  END IF;
  UPDATE public.ordenes_pago
     SET comparada_at = now(), sin_acceso_at = NULL, sin_acceso_confirmado_at = NULL, acceso_volvio_at = NULL
   WHERE id = p_orden_id RETURNING * INTO v_orden;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'pagos: orden no disponible' USING ERRCODE = 'PT404', HINT = 'orden_no_disponible';
  END IF;

  -- Si la orden se acaba de mover, o tiene un movimiento en camino, lo leído puede ser de antes: se juzga mañana.
  IF v_orden.actualizada_at > now() - interval '10 minutes' OR EXISTS (
       SELECT 1 FROM public.pagos_operaciones op
        WHERE op.orden_id = p_orden_id
          AND (op.estado = 'pendiente' OR op.resuelta_at > now() - interval '10 minutes')) THEN
    RETURN NULL;
  END IF;

  -- Lo que se pierde en una disputa cuenta aquí como devuelto. El procesador lo lleva aparte.
  v_perdido := (SELECT coalesce(sum(coalesce(c.monto, v_orden.monto_capturado)), 0) FROM public.pagos_contracargos c
                 WHERE c.orden_id = p_orden_id AND c.estado = 'perdido');
  v_disputa := (SELECT min(d.leida ->> 'estado') FROM jsonb_array_elements(p_contracargos) d(leida)
                 WHERE NOT EXISTS (
                   SELECT 1 FROM public.pagos_contracargos c
                    WHERE c.orden_id = p_orden_id AND c.contracargo_externo_id = d.leida ->> 'id'
                      AND (c.estado = d.leida ->> 'estado' OR c.actualizado_at > now() - interval '10 minutes')));
  v_motivo := CASE
    WHEN (p_pago ->> 'capturado')::numeric <> v_orden.monto_capturado THEN 'otro_cobrado'
    WHEN least(v_orden.monto_capturado, (p_pago ->> 'reembolsado')::numeric + v_perdido) <> v_orden.monto_reembolsado
      THEN 'otro_devuelto'
    WHEN p_pago ->> 'estado' = 'requiere_captura' AND v_orden.estado IN ('cancelada', 'expirada') THEN 'sigue_apartado'
    WHEN v_disputa IS NOT NULL THEN 'otra_disputa' END;
  IF v_motivo IS NULL THEN
    -- Lo que se haya avisado de esta orden ya se arregló: si vuelve a pasar, es otra vez.
    UPDATE public.pagos_alertas a SET detalle = a.detalle || '{"ya_cuadro": true}'::jsonb
     WHERE a.tipo = 'inconsistencia' AND a.orden_id = p_orden_id AND a.detalle ? 'capturado';
    RETURN NULL;
  END IF;

  -- De lo mismo no se avisa dos veces, aunque la alerta ya esté atendida: se compara cada día y puede seguir igual. Se
  -- mira la última que salió de aquí, que es la que lleva `capturado`: otras partes también abren `inconsistencia`.
  v_detalle := jsonb_strip_nulls(jsonb_build_object('motivo', v_motivo, 'estado_pago', p_pago ->> 'estado',
    'capturado', p_pago -> 'capturado', 'reembolsado', p_pago -> 'reembolsado',
    'estado', CASE WHEN v_motivo = 'otra_disputa' THEN v_disputa END));
  IF v_detalle = (SELECT a.detalle FROM public.pagos_alertas a
                   WHERE a.tipo = 'inconsistencia' AND a.orden_id = p_orden_id AND a.detalle ? 'capturado'
                   ORDER BY a.creada_at DESC LIMIT 1)
     OR NOT public.pagos_alertar('inconsistencia', p_orden_id, NULL, v_detalle) THEN
    RETURN NULL;
  END IF;
  RETURN 'inconsistencia';
END
$$;

CREATE OR REPLACE FUNCTION public.pagos_revisar_latido()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ultimo  timestamptz;
  v_faltan  bigint;
  v_vuelven uuid[];
  v_cuenta  record;
  v_ultima  record;
  v_vivas   uuid[] := '{}';
BEGIN
  -- Las que no se pudieron leer porque su cuenta no daba acceso. Si esa cuenta ya contestó por otra compra, dejan de
  -- estar así; si contestó otra cuenta, la llave sirve. En los dos casos se intentan ya, sin esperar sus 6 horas.
  WITH ultimas AS MATERIALIZED (
    SELECT c.proveedor, c.cuenta_externa_id, max(c.comparada_at) AS contesto FROM public.ordenes_pago c
     WHERE c.comparada_at IS NOT NULL GROUP BY c.proveedor, c.cuenta_externa_id
  ), contestan AS (
    SELECT o.id, s.misma FROM public.ordenes_pago o
     CROSS JOIN LATERAL (
       SELECT bool_or(u.cuenta_externa_id = o.cuenta_externa_id) AS misma FROM ultimas u
        WHERE u.proveedor = o.proveedor AND u.contesto > o.sin_acceso_at
          AND (u.cuenta_externa_id = o.cuenta_externa_id OR u.contesto > o.comparacion_tomada_at)) s
     WHERE o.sin_acceso_at IS NOT NULL AND (s.misma OR (NOT s.misma AND o.sin_acceso_confirmado_at IS NULL))
     ORDER BY o.id
       FOR UPDATE OF o SKIP LOCKED
  ), listas AS (
    UPDATE public.ordenes_pago o
       SET comparacion_tomada_at = NULL,
           sin_acceso_at = CASE WHEN NOT t.misma THEN o.sin_acceso_at END,
           sin_acceso_confirmado_at = NULL,
           acceso_volvio_at = CASE WHEN o.sin_acceso_confirmado_at IS NOT NULL THEN now() ELSE o.acceso_volvio_at END
      FROM contestan t WHERE o.id = t.id
    RETURNING o.id, o.acceso_volvio_at
  )
  SELECT coalesce(array_agg(l.id) FILTER (WHERE l.acceso_volvio_at = now()), '{}') INTO v_vuelven FROM listas l;

  -- La comparación de cada día no depende del piloto: lo ya cobrado se compara aunque hoy nadie pueda vender. Es una
  -- alerta por todas; si la atienden y siguen así, sale otra a las 24 horas. Un reclamo o una disputa pueden meter a la
  -- lista una orden vieja: sus dos días cuentan desde que se movió, no desde su cobro. Las de una cuenta que ya no da
  -- acceso tienen su propia alerta, más abajo; las que acaban de volver se cuentan desde la siguiente revisión.
  v_faltan := (SELECT count(*) FROM public.pagos_por_comparar() c JOIN public.ordenes_pago o ON o.id = c.orden_id
                WHERE greatest(c.desde, o.actualizada_at,
                        (SELECT max(d.creado_at) FROM public.pagos_contracargos d WHERE d.orden_id = o.id))
                      < now() - interval '2 days'
                  AND o.sin_acceso_confirmado_at IS NULL
                  AND o.id <> ALL (v_vuelven));
  IF v_faltan > 0 AND NOT EXISTS (
       SELECT 1 FROM public.pagos_alertas a
        WHERE a.tipo = 'inconsistencia' AND a.orden_id IS NULL AND a.detalle ->> 'motivo' = 'sin_comparar'
          AND a.atendida_at > now() - interval '24 hours') THEN
    PERFORM public.pagos_alertar('inconsistencia', NULL, NULL,
      jsonb_build_object('motivo', 'sin_comparar', 'ordenes', v_faltan::text));
  END IF;
  -- La que sigue abierta dice cuántas faltan ahora, no las del día en que salió. Así, una sola no esconde a las demás.
  UPDATE public.pagos_alertas a SET detalle = a.detalle || jsonb_build_object('ordenes', v_faltan::text)
   WHERE a.tipo = 'inconsistencia' AND a.atendida_at IS NULL AND a.detalle ->> 'motivo' = 'sin_comparar'
     AND a.detalle ->> 'ordenes' <> v_faltan::text;

  -- Una alerta por cada vendedor cuya cuenta ya no da acceso, con cuántas compras quedaron sin comparar. Atendida, no
  -- sale otra por lo mismo: solo si ahora son más compras, o si la cuenta contestó después y otra vez dejó de hacerlo.
  -- La cuenta que se desvinculó se busca por su vendedor; si ya no queda ni él, la alerta va con una de sus órdenes que
  -- no tenga ya otra abierta de este tipo. Si todas tienen, sale cuando atiendan alguna.
  FOR v_cuenta IN
    SELECT cv.id, array_agg(o.id) AS ordenes, count(*) AS cuantas, max(s.contesto) AS contesto,
           (min(o.id::text) FILTER (WHERE NOT EXISTS (
             SELECT 1 FROM public.pagos_alertas a
              WHERE a.tipo = 'inconsistencia' AND a.orden_id = o.id AND a.atendida_at IS NULL)))::uuid AS una_orden
      FROM public.ordenes_pago o
      LEFT JOIN LATERAL (
        SELECT v.id FROM public.pagos_cuentas_vendedor v
         WHERE (v.proveedor = o.proveedor AND v.cuenta_externa_id = o.cuenta_externa_id) OR v.user_id = o.seller_id
         ORDER BY (v.cuenta_externa_id = o.cuenta_externa_id) IS TRUE DESC LIMIT 1) cv ON true
      LEFT JOIN (
        SELECT c.proveedor, c.cuenta_externa_id, max(c.comparada_at) AS contesto FROM public.ordenes_pago c
         GROUP BY c.proveedor, c.cuenta_externa_id) s
        ON s.proveedor = o.proveedor AND s.cuenta_externa_id = o.cuenta_externa_id
     WHERE o.sin_acceso_confirmado_at IS NOT NULL
     GROUP BY cv.id, CASE WHEN cv.id IS NULL THEN o.proveedor || o.cuenta_externa_id END
  LOOP
    -- La abierta va primero. Su número se pone al día aquí abajo; el de la atendida es el que vio quien la atendió.
    SELECT a.atendida_at, (a.detalle ->> 'ordenes')::bigint AS ordenes INTO v_ultima FROM public.pagos_alertas a
     WHERE a.tipo = 'inconsistencia' AND a.detalle ->> 'motivo' = 'cuenta_sin_acceso'
       AND (a.cuenta_id = v_cuenta.id OR (v_cuenta.id IS NULL AND a.orden_id = ANY (v_cuenta.ordenes)))
     ORDER BY a.atendida_at DESC NULLS FIRST LIMIT 1;
    IF (NOT FOUND OR (v_ultima.atendida_at IS NOT NULL
          AND (v_cuenta.cuantas > v_ultima.ordenes OR v_cuenta.contesto > v_ultima.atendida_at)))
       AND coalesce(v_cuenta.id, v_cuenta.una_orden) IS NOT NULL THEN
      PERFORM public.pagos_alertar('inconsistencia', CASE WHEN v_cuenta.id IS NULL THEN v_cuenta.una_orden END, v_cuenta.id,
        jsonb_build_object('motivo', 'cuenta_sin_acceso', 'ordenes', v_cuenta.cuantas::text));
    END IF;
    WITH viva AS (
      UPDATE public.pagos_alertas a SET detalle = a.detalle || jsonb_build_object('ordenes', v_cuenta.cuantas::text)
       WHERE a.tipo = 'inconsistencia' AND a.atendida_at IS NULL AND a.detalle ->> 'motivo' = 'cuenta_sin_acceso'
         AND (a.cuenta_id = v_cuenta.id OR (v_cuenta.id IS NULL AND a.orden_id = ANY (v_cuenta.ordenes)))
      RETURNING a.id
    )
    SELECT v_vivas || coalesce(array_agg(viva.id), '{}') INTO v_vivas FROM viva;
  END LOOP;
  -- La que sigue abierta y su cuenta ya contesta.
  UPDATE public.pagos_alertas a SET detalle = a.detalle || '{"ordenes": "0"}'::jsonb
   WHERE a.tipo = 'inconsistencia' AND a.atendida_at IS NULL AND a.detalle ->> 'motivo' = 'cuenta_sin_acceso'
     AND a.detalle ->> 'ordenes' <> '0' AND a.id <> ALL (v_vivas);

  IF NOT EXISTS (SELECT 1 FROM public.pagos_cuentas_vendedor cv WHERE cv.habilitado_piloto) THEN
    RETURN;
  END IF;
  SELECT l.ultimo_at INTO v_ultimo FROM public.pagos_latido l WHERE l.id;
  IF v_ultimo IS NULL OR v_ultimo < now() - interval '5 minutes' THEN
    PERFORM public.pagos_alertar('trabajador_sin_latido', NULL, NULL,
      jsonb_build_object('ultimo_at', v_ultimo));
  END IF;
END
$$;

-- Lo que dice es lo que explica la página (apps/web/lib/pagos/alertas.ts), sin el qué hacer.
CREATE OR REPLACE FUNCTION public.pagos_avisar_de_alerta()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_cual   text;
  v_titulo text;
  v_paso   text;
  v_para   uuid;
BEGIN
  -- Un movimiento que no termina se reintenta solo. Si alguien atiende su alerta antes, el siguiente intento abre otra
  -- igual: de esa ya se avisó y no vuelve a sonar. A las 24 horas de atendida sí, que es cuando vencer_ordenes insiste
  -- con la orden que no pudo cerrar.
  IF NEW.tipo IN ('operacion_atascada', 'inconsistencia') AND EXISTS (
       SELECT 1 FROM public.pagos_alertas a
        WHERE a.tipo = NEW.tipo AND a.orden_id = NEW.orden_id AND a.detalle = NEW.detalle
          AND a.atendida_at > now() - interval '24 hours') THEN
    RETURN NULL;
  END IF;

  -- El mismo tipo cuenta cosas distintas según su detalle.
  v_cual := CASE
    WHEN NEW.tipo = 'contracargo' AND NEW.detalle ->> 'estado' IN ('ganado', 'perdido')
      THEN 'contracargo_' || (NEW.detalle ->> 'estado')
    WHEN NEW.tipo = 'inconsistencia' AND NEW.detalle ->> 'motivo' IN ('vencimiento_fallido', 'sin_comparar', 'cuenta_sin_acceso')
      THEN NEW.detalle ->> 'motivo'
    ELSE NEW.tipo END;

  SELECT t.titulo, t.paso INTO v_titulo, v_paso FROM (VALUES
      ('fuera_de_banda', 'Un pago se movió por fuera de VICINO',
       'El procesador avisó de un cobro, una anulación o un reembolso que VICINO no pidió. La cuenta del vendedor quedó suspendida.'),
      ('captura_fallida', 'No se pudo cobrar una venta entregada',
       'El comprador ya dio su código de entrega, pero el procesador rechazó el cobro.'),
      ('captura_atascada', 'Un cobro lleva más de 10 minutos sin confirmarse',
       'El comprador ya dio su código, pero el procesador todavía no confirma el cobro. El sistema lo sigue intentando.'),
      ('operacion_atascada', 'Un movimiento de dinero no se termina',
       'VICINO lo intentó 10 veces o más y el procesador no da una respuesta clara. El sistema lo sigue intentando.'),
      ('anulacion_fallida', 'No se pudo liberar el monto apartado',
       'La orden ya se cerró, pero el procesador no aceptó soltar el monto. Puede seguir apartado en la tarjeta del comprador.'),
      ('reembolso_fallido', 'Un reembolso no salió',
       'El procesador rechazó la devolución. El comprador todavía no tiene su dinero.'),
      ('autorizacion_vencida', 'El apartado venció antes de cobrar',
       'El comprador ya dio su código, pero el banco soltó el monto antes del cobro. La orden se canceló y ya no se puede cobrar.'),
      ('autorizacion_por_vencer', 'A un monto apartado le quedan pocas horas',
       'Si no se cobra o se cancela pronto, el banco lo suelta y ya no se podrá cobrar.'),
      ('vendedor_suspendido', 'Se suspendió la cuenta de un vendedor',
       'Se escribieron demasiados códigos de entrega incorrectos. El vendedor no puede recibir pagos con tarjeta.'),
      ('contracargo', 'Un comprador reclamó el cobro a su banco',
       'El banco revisa el cobro y decide si le devuelve el dinero al comprador.'),
      ('contracargo_ganado', 'El banco le dio la razón al vendedor', 'Terminó la disputa de un cobro.'),
      ('contracargo_perdido', 'El banco le dio la razón al comprador',
       'Terminó la disputa de un cobro. El dinero regresa al comprador.'),
      ('reclamo_abierto', 'Un comprador abrió un reclamo', 'El comprador dice que hubo un problema con su compra.'),
      ('evento_atascado', 'Un aviso del procesador no se pudo leer',
       'VICINO lo intentó muchas veces y lo dejó de intentar. Alguna orden puede tener un estado viejo, y puede haber más avisos así.'),
      ('trabajador_sin_latido', 'El proceso automático de pagos no responde',
       'Es el que cancela lo vencido y reintenta los cobros. Lleva más de 5 minutos sin dar señal.'),
      ('inconsistencia', 'VICINO y el procesador no coinciden',
       'El estado del pago en el procesador no corresponde con el de la orden en VICINO.'),
      ('vencimiento_fallido', 'Una orden vencida no se pudo cerrar',
       'Se acabó su plazo, pero el sistema no pudo cancelarla. El monto puede seguir apartado. El sistema lo sigue intentando.'),
      ('sin_comparar', 'Faltan pagos por comparar con el procesador',
       'VICINO compara una vez al día, con el procesador, los pagos que todavía pueden cambiar, por si se perdió un aviso. Al menos uno lleva más de dos días sin compararse.'),
      ('cuenta_sin_acceso', 'La cuenta de un vendedor ya no da acceso',
       'El procesador ya no deja ver sus pagos: pudo cerrar su cuenta o desconectarla de VICINO. Sus compras quedan sin comparar; si la cuenta vuelve, se comparan solas.'),
      ('aviso_fallido', 'Faltó un aviso de un pago',
       'El pago siguió su curso, pero uno de sus avisos no se pudo mandar. El sistema no lo vuelve a intentar.')
    ) t(cual, titulo, paso) WHERE t.cual = v_cual;

  FOR v_para IN SELECT DISTINCT ur.user_id FROM public.user_roles ur WHERE ur.role::text = 'admin' LOOP
    BEGIN
      PERFORM public.pagos_avisar_a(v_para, 'alerta_de_pago',
        coalesce(v_titulo, 'Hay una alerta nueva de pagos'), coalesce(v_paso, 'Ábrela para ver qué pasó y qué hacer.'),
        jsonb_build_object('alerta_id', NEW.id), 'pago-alerta');
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'pagos_avisar_de_alerta: la alerta % no le llego a un admin (%)', NEW.id, SQLSTATE;
    END;
  END LOOP;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'pagos_avisar_de_alerta: la alerta % no le llego a nadie (%)', NEW.id, SQLSTATE;
  RETURN NULL;
END
$$;

REVOKE ALL ON FUNCTION public.pagos_por_comparar() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pagos_anotar_sin_acceso(uuid, boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pagos_anotar_comparacion(uuid, jsonb, jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pagos_revisar_latido() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pagos_avisar_de_alerta() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.pagos_anotar_sin_acceso(uuid, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.pagos_anotar_comparacion(uuid, jsonb, jsonb) TO service_role;

DO $verify$
DECLARE
  v record;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('public.pagos_revisar_latido()', '65d8e6a302939c73ab25ae1c7ceaa273', false),
      ('public.pagos_avisar_de_alerta()', 'ea6bfabec5050e7c2f8cd25b612ca379', false),
      ('public.pagos_por_comparar()', '06fa718ed784cbf44b1a14ad2bb4b662', false),
      ('public.pagos_anotar_comparacion(uuid, jsonb, jsonb)', '6ad0333f17bfb127e633c80986dbc737', true),
      ('public.pagos_anotar_sin_acceso(uuid, boolean)', 'fdfdbdc6c57dcba0f7a19291fd192faa', true)
    ) t(funcion, ahora, del_servidor)
  LOOP
    -- El md5 también dice que los acentos llegaron bien. Corren como el dueño de las tablas, a quien RLS no le
    -- esconde filas.
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                    WHERE p.oid = v.funcion::regprocedure AND p.prosecdef AND p.proconfig = ARRAY['search_path=""']
                      AND md5(replace(p.prosrc, chr(13), '')) = v.ahora
                      AND p.proowner = (SELECT c.relowner FROM pg_catalog.pg_class c
                                         WHERE c.oid = 'public.ordenes_pago'::regclass))
       OR has_function_privilege('anon', v.funcion, 'EXECUTE')
       OR has_function_privilege('authenticated', v.funcion, 'EXECUTE')
       OR has_function_privilege('service_role', v.funcion, 'EXECUTE') IS DISTINCT FROM v.del_servidor THEN
      RAISE EXCEPTION 'pagos: % no quedo como debe', v.funcion;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM pg_catalog.pg_attribute a
       WHERE a.attrelid = 'public.ordenes_pago'::regclass
         AND a.attname IN ('sin_acceso_at', 'sin_acceso_confirmado_at', 'acceso_volvio_at') AND a.atttypid = 'timestamptz'::regtype
         AND NOT has_column_privilege('anon', a.attrelid, a.attnum, 'SELECT')
         AND NOT has_column_privilege('authenticated', a.attrelid, a.attnum, 'SELECT')) <> 3 THEN
    RAISE EXCEPTION 'pagos: las fechas de la cuenta sin acceso no quedaron como deben';
  END IF;
END
$verify$;

NOTIFY pgrst, 'reload schema';
