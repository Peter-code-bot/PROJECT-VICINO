-- Pago al recibir: comparar cada día los pagos con el procesador, por si se perdió un aviso suyo.
--
--   ordenes_pago.comparada_at y comparacion_tomada_at (nuevas)
--       Cuándo se comparó la orden por última vez, y cuándo se intentó. Ninguna persona las ve.
--   pagos_por_comparar (nueva, interna)
--       Las órdenes a las que ya les toca, y desde cuándo. Es el único lugar con los plazos.
--   pagos_tomar_comparaciones y pagos_anotar_comparacion (nuevas, del servidor)
--       El trabajador toma unas cuantas, le pregunta al procesador, aplica lo que lee con aplicar_evento_pago, como
--       cualquier aviso, y lo anota. Si aun así algo no cuadra, abre una alerta `inconsistencia`.
--   pagos_revisar_latido
--       Además avisa si alguna orden lleva más de dos días sin compararse: una sola alerta por todas, con cuántas son.
--   pagos_avisar_de_alerta
--       El texto de esa alerta. Lo demás es el cuerpo de 20261231000500.
--
-- ORDEN CON LAS FUNCIONES: da igual cuál sale primero. Sin esta migración el trabajador no compara y lo demás corre
-- igual. Con ella y el trabajador de antes tampoco compara, y la alerta lo dice a los dos días del primer cobro.
--
-- FRENO. Parte de los cuerpos de pagos_revisar_latido (20261217090600) y pagos_avisar_de_alerta (20261231000500). Si el
-- vivo es otro, no aplica nada. Los que deja esta migración también pasan: se puede repetir.
--
-- Sin BEGIN/COMMIT: la transacción la pone quien la aplica.
-- Reversión: docs/rollback/20261231000900_pagos_comparacion_diaria_rollback.sql
-- Prueba: scripts/test-pagos-comparacion-diaria-sql.ts

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v     record;
  v_md5 text;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('public.pagos_revisar_latido()', '473b5261f28bcf660dddb208e1c38498', '8679b85f939fd5210124d03094524f21'),
      ('public.pagos_avisar_de_alerta()', 'cb415d151d6fd50df721f2e1f9c3ddcd', 'e6488c940d670695e3638494c461e704'),
      ('public.pagos_por_comparar()', NULL, '6dd169d234db88173647cb8d2bb3123d'),
      ('public.pagos_tomar_comparaciones(integer)', NULL, 'd5f22a58f0ee6d015a0af8b1e0e54e74'),
      ('public.pagos_anotar_comparacion(uuid, jsonb, jsonb)', NULL, 'fb45e34b108ff00739a3265afc04f1bd')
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
  ADD COLUMN IF NOT EXISTS comparada_at timestamptz,
  ADD COLUMN IF NOT EXISTS comparacion_tomada_at timestamptz;

COMMENT ON COLUMN public.ordenes_pago.comparada_at IS
  'Última vez que se comparó completa con el procesador. Sin fecha, todavía no le ha tocado.';
COMMENT ON COLUMN public.ordenes_pago.comparacion_tomada_at IS
  'Último intento de compararla. La que falla espera 6 horas: no le quita su lugar a las demás.';

-- Las que tienen un pago en el procesador y todavía pueden cambiar por fuera. Los plazos son los de Stripe:
--   120 días desde el cobro. Es lo que por lo general tiene una persona para disputarlo con su banco
--     (docs.stripe.com/disputes/how-disputes-work). Con una disputa sin resultado, o en revisión, se compara hasta que
--     termine.
--   80 días desde que se cerró con algo devuelto, aunque el cobro sea viejo. Una devolución puede fallar mucho después:
--     sin saldo en la cuenta de quien vende espera 45 días, y el banco puede regresarla hasta 30 días más tarde
--     (docs.stripe.com/refunds). Los otros 5 son para alcanzar a compararla.
--   7 días desde que se canceló o se venció sin cobrar. Un apartado en línea no dura más
--     (docs.stripe.com/payments/place-a-hold-on-a-payment-method).
-- Le toca una vez al día, y la primera es al día siguiente del cobro o del cierre: antes, los avisos siguen en camino.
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
         OR (o.estado IN ('cancelada', 'expirada') AND o.cerrada_at > now() - interval '7 days'))
    ) t
   WHERE t.desde < now() - interval '1 day';
$$;

-- Las que llevan más tiempo sin compararse van primero. Quedan tomadas 6 horas: dos pasadas a la vez no repiten una.
CREATE OR REPLACE FUNCTION public.pagos_tomar_comparaciones(p_limite integer DEFAULT 20)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_res jsonb;
BEGIN
  IF coalesce((SELECT auth.role()), '') <> 'service_role' THEN
    RAISE EXCEPTION 'canal' USING ERRCODE = '42501', HINT = 'canal_de_servidor';
  END IF;
  WITH tomadas AS (
    SELECT o.id, c.desde FROM public.pagos_por_comparar() c JOIN public.ordenes_pago o ON o.id = c.orden_id
     WHERE o.comparacion_tomada_at IS NULL OR o.comparacion_tomada_at < now() - interval '6 hours'
     ORDER BY c.desde, o.id
     LIMIT greatest(1, least(coalesce(p_limite, 20), 100))
     FOR UPDATE OF o SKIP LOCKED
  ), arrendadas AS (
    UPDATE public.ordenes_pago o SET comparacion_tomada_at = now()
      FROM tomadas t WHERE o.id = t.id
    RETURNING o.id, o.proveedor, o.cuenta_externa_id, o.pago_externo_id, t.desde
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('orden_id', a.id, 'proveedor', a.proveedor,
           'cuenta_externa_id', a.cuenta_externa_id, 'pago_externo_id', a.pago_externo_id)
           ORDER BY a.desde, a.id), '[]'::jsonb)
    INTO v_res FROM arrendadas a;
  RETURN v_res;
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
  UPDATE public.ordenes_pago SET comparada_at = now() WHERE id = p_orden_id RETURNING * INTO v_orden;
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
  v_ultimo timestamptz;
  v_faltan bigint;
BEGIN
  -- La comparación de cada día no depende del piloto: lo ya cobrado se compara aunque hoy nadie pueda vender. Es una
  -- alerta por todas; si la atienden y siguen así, sale otra a las 24 horas. Un reclamo o una disputa pueden meter a la
  -- lista una orden vieja: sus dos días cuentan desde que se movió, no desde su cobro.
  v_faltan := (SELECT count(*) FROM public.pagos_por_comparar() c JOIN public.ordenes_pago o ON o.id = c.orden_id
                WHERE greatest(c.desde, o.actualizada_at,
                        (SELECT max(d.creado_at) FROM public.pagos_contracargos d WHERE d.orden_id = o.id))
                      < now() - interval '2 days');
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
    WHEN NEW.tipo = 'inconsistencia' AND NEW.detalle ->> 'motivo' IN ('vencimiento_fallido', 'sin_comparar')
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
REVOKE ALL ON FUNCTION public.pagos_tomar_comparaciones(integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pagos_anotar_comparacion(uuid, jsonb, jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pagos_revisar_latido() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pagos_avisar_de_alerta() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.pagos_tomar_comparaciones(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.pagos_anotar_comparacion(uuid, jsonb, jsonb) TO service_role;

DO $verify$
DECLARE
  v record;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('public.pagos_por_comparar()', '6dd169d234db88173647cb8d2bb3123d', false),
      ('public.pagos_tomar_comparaciones(integer)', 'd5f22a58f0ee6d015a0af8b1e0e54e74', true),
      ('public.pagos_anotar_comparacion(uuid, jsonb, jsonb)', 'fb45e34b108ff00739a3265afc04f1bd', true),
      ('public.pagos_revisar_latido()', '8679b85f939fd5210124d03094524f21', false),
      ('public.pagos_avisar_de_alerta()', 'e6488c940d670695e3638494c461e704', false)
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
       WHERE a.attrelid = 'public.ordenes_pago'::regclass AND a.attname IN ('comparada_at', 'comparacion_tomada_at')
         AND a.atttypid = 'timestamptz'::regtype
         AND NOT has_column_privilege('anon', a.attrelid, a.attnum, 'SELECT')
         AND NOT has_column_privilege('authenticated', a.attrelid, a.attnum, 'SELECT')) <> 2 THEN
    RAISE EXCEPTION 'pagos: las fechas de la comparacion no quedaron como deben';
  END IF;
END
$verify$;

NOTIFY pgrst, 'reload schema';
