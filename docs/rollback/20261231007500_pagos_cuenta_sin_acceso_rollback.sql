-- Reversión de 20261231007500_pagos_cuenta_sin_acceso. Se corre a mano, como postgres.
--
-- Las cuatro funciones vuelven a sus cuerpos de 20261231000900 y se pierde qué órdenes eran de una cuenta sin acceso:
-- vuelven a contar en «faltan pagos por comparar». Las alertas ya abiertas se quedan. Ni la web ni las funciones se
-- tocan: el trabajador, sin pagos_anotar_sin_acceso, sigue como antes.
--
-- Sin BEGIN/COMMIT a propósito: scripts/test-pago-al-recibir-sql.ts la corre dentro de su propia transacción. Fuera de
-- las pruebas va siempre envuelta en BEGIN; ... COMMIT;, con la fila 20261231007500 de
-- supabase_migrations.schema_migrations quitada en la misma transacción: sin eso la migración no se puede volver a
-- aplicar con scripts/apply-migration.mjs.

SET LOCAL lock_timeout = '5s';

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

DROP FUNCTION IF EXISTS public.pagos_anotar_sin_acceso(uuid, boolean);

ALTER TABLE public.ordenes_pago
  DROP COLUMN IF EXISTS sin_acceso_at,
  DROP COLUMN IF EXISTS sin_acceso_confirmado_at,
  DROP COLUMN IF EXISTS acceso_volvio_at;

NOTIFY pgrst, 'reload schema';
