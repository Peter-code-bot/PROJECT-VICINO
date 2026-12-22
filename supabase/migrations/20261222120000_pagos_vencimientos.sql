-- Pago al recibir: los vencimientos no se atoran.
--
--   vencer_ordenes              varias ordenes van en una transaccion, asi que ya no espera los candados de
--                               nadie: la ocupada queda para la siguiente vuelta y la que falla no detiene a
--                               las demas ni les quita el lugar. Hasta 20 por vuelta (corre cada minuto). Las
--                               alertas se abren una vez por episodio, salvo la de la orden que no puede vencer,
--                               que vuelve cada 24 horas aunque la atiendan. Se devuelven en una lista, la que
--                               pagos-trabajador manda a Sentry.
--   expire_stale_confirmations  vence tambien la venta protegida cuya orden ya termino sin cobrarse; antes se
--                               quedaba pendiente para siempre.
--
-- FRENO. Parte de los cuerpos de 20261217090300 y 20261217090500. Si los vivos son otros, se detiene sin aplicar
-- nada: hay que rehacer el cambio sobre la definicion viva.
--
-- Sin BEGIN/COMMIT: scripts/apply-migration.mjs envuelve el archivo.
-- Reversion: docs/rollback/20261222120000_pagos_vencimientos_rollback.sql

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v     record;
  v_md5 text;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('public.vencer_ordenes()',             'a5cd7ff0d525b6c2acdad2352542952c'),
      ('public.expire_stale_confirmations()', '4e4a6429c29b9317da733df0e7396b52')
    ) t(funcion, esperado)
  LOOP
    v_md5 := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
               WHERE p.oid = to_regprocedure(v.funcion));
    IF v_md5 IS DISTINCT FROM v.esperado THEN
      RAISE EXCEPTION 'pagos: el cuerpo vivo de % no es el revisado (md5 %). No se aplica nada.', v.funcion, v_md5;
    END IF;
  END LOOP;
END
$freno$;

-- Vencimientos, una vuelta por minuto. Nunca anula una orden con codigo verificado (C3): la escala.
-- Los candados de cada orden duran hasta el final de la vuelta. Por eso chat, venta y orden van con NOWAIT y el
-- vendedor con pg_try: esperar aqui podria cerrar un ciclo con quien esta usando otra orden del mismo vendedor.
-- Lo que bloqueen los disparadores de la venta espera a lo mas lock_timeout, menos que deadlock_timeout (1 s).
CREATE OR REPLACE FUNCTION public.vencer_ordenes()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '500ms'
AS $$
DECLARE
  v_fila       record;
  v_orden      public.ordenes_pago%ROWTYPE;
  v_expiradas  integer := 0;
  v_canceladas integer := 0;
  v_fallidas   uuid[]  := '{}';
  v_alertas    jsonb   := '[]'::jsonb;
BEGIN
  IF coalesce((SELECT auth.role()), '') <> 'service_role' THEN
    RAISE EXCEPTION 'canal' USING ERRCODE = '42501', HINT = 'canal_de_servidor';
  END IF;

  -- Una vuelta a la vez: la que llega con otra en curso no tiene nada que hacer.
  IF NOT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended('pagos:vencer', 0)) THEN
    RETURN jsonb_build_object('expiradas', 0, 'canceladas', 0, 'alertas', v_alertas);
  END IF;

  -- pendiente_pago vencida -> expirada; autorizada sin entrega a tiempo -> cancelada; las dos con anular si
  -- hay pago externo. Hasta 20 por vuelta. Mira 60, por las ocupadas. Las que ya fallaron (tuvieron una alerta
  -- inconsistencia) van al final y al azar: por muchas que sean no tapan a las demas, y todas se vuelven a intentar.
  FOR v_fila IN
    SELECT o.id, o.chat_id, o.sale_confirmation_id, o.seller_id
      FROM public.ordenes_pago o
     CROSS JOIN LATERAL (SELECT EXISTS (
             SELECT 1 FROM public.pagos_alertas a
              WHERE a.tipo = 'inconsistencia' AND a.orden_id = o.id) AS ya_fallo) f
     WHERE (o.estado = 'pendiente_pago' AND o.pagar_antes_de < now())
        OR (o.estado = 'autorizada' AND o.entregar_antes_de < now())
     ORDER BY f.ya_fallo, CASE WHEN f.ya_fallo THEN random() END,
              CASE o.estado WHEN 'autorizada' THEN o.entregar_antes_de ELSE o.pagar_antes_de END, o.id
     LIMIT 60
  LOOP
    EXIT WHEN v_expiradas + v_canceladas >= 20;
    BEGIN
      -- El orden de pagos_bloquear_orden, sin esperar.
      IF v_fila.chat_id IS NOT NULL THEN
        PERFORM 1 FROM public.chats c WHERE c.id = v_fila.chat_id FOR UPDATE NOWAIT;
      END IF;
      IF v_fila.sale_confirmation_id IS NOT NULL THEN
        PERFORM 1 FROM public.sale_confirmations s WHERE s.id = v_fila.sale_confirmation_id FOR UPDATE NOWAIT;
      END IF;
      IF v_fila.seller_id IS NOT NULL AND NOT pg_catalog.pg_try_advisory_xact_lock(
           pg_catalog.hashtextextended('pagos:vendedor:' || v_fila.seller_id::text, 0)) THEN
        RAISE EXCEPTION 'pagos: vendedor ocupado' USING ERRCODE = 'lock_not_available';
      END IF;
      SELECT * INTO v_orden FROM public.ordenes_pago o WHERE o.id = v_fila.id FOR UPDATE NOWAIT;

      IF v_orden.estado = 'pendiente_pago' AND v_orden.pagar_antes_de < now() THEN
        PERFORM public.pagos_cambiar_estado(v_orden.id, 'pendiente_pago', 'expirada', 'orden.expirada');
        IF v_orden.pago_externo_id IS NOT NULL THEN
          PERFORM public.pagos_crear_operacion(v_orden.id, 'anular', v_orden.monto_autorizado, NULL, interval '0');
        END IF;
        v_expiradas := v_expiradas + 1;
      ELSIF v_orden.estado = 'autorizada' AND v_orden.entregar_antes_de < now() AND NOT EXISTS (
              SELECT 1 FROM public.ordenes_codigo_entrega c
               WHERE c.orden_id = v_orden.id AND c.verificado_at IS NOT NULL) THEN
        PERFORM public.pagos_cambiar_estado(v_orden.id, 'autorizada', 'cancelada', 'entrega.vencida');
        IF v_orden.pago_externo_id IS NOT NULL THEN
          PERFORM public.pagos_crear_operacion(v_orden.id, 'anular', v_orden.monto_autorizado, NULL, interval '0');
        END IF;
        v_canceladas := v_canceladas + 1;
      END IF;
    EXCEPTION
      WHEN lock_not_available OR deadlock_detected THEN
        NULL;  -- ocupada: la siguiente vuelta la toma
      WHEN OTHERS THEN
        RAISE WARNING 'pagos: la orden % no pudo vencer (%)', v_fila.id, SQLSTATE;
        v_fallidas := v_fallidas || v_fila.id;
    END;
  END LOOP;

  -- Alertas: captura_pendiente sin cambios hace mas de 10 min (nunca anula), viva sin captura y cerca del
  -- vencimiento de la autorizacion, y la que no pudo vencer. Una por episodio: si desde el ultimo cambio de la
  -- orden ya hubo una de ese tipo, abierta o atendida, no se repite. La que no pudo vencer no cambia al fallar, asi
  -- que atenderla no la calla: vuelve a las 24 horas. Tampoco la calla otra inconsistencia ya atendida.
  FOR v_fila IN
    SELECT o.id, t.tipo, t.detalle
      FROM public.ordenes_pago o
     CROSS JOIN LATERAL (VALUES
             ('captura_atascada', o.estado = 'captura_pendiente' AND o.actualizada_at < now() - interval '10 minutes',
                '{}'::jsonb),
             ('autorizacion_por_vencer', o.estado IN ('autorizada', 'captura_pendiente', 'captura_fallida', 'en_disputa')
                AND o.monto_capturado = 0 AND o.vence_autorizacion_at - interval '6 hours' < now(), '{}'),
             ('inconsistencia', o.id = ANY (v_fallidas), '{"motivo": "vencimiento_fallido"}')
           ) t(tipo, toca, detalle)
     WHERE t.toca AND NOT EXISTS (
             SELECT 1 FROM public.pagos_alertas a
              WHERE a.tipo = t.tipo AND a.orden_id = o.id AND a.creada_at >= o.actualizada_at
                AND a.detalle @> t.detalle
                AND (t.tipo <> 'inconsistencia' OR coalesce(a.atendida_at, now()) > now() - interval '24 hours'))
  LOOP
    BEGIN
      IF public.pagos_alertar(v_fila.tipo, v_fila.id, NULL, v_fila.detalle) THEN
        v_alertas := v_alertas || jsonb_build_object('alerta', v_fila.tipo, 'orden_id', v_fila.id);
      END IF;
    EXCEPTION WHEN lock_not_available THEN
      NULL;  -- la orden esta en uso: se abre en la siguiente vuelta
    END;
  END LOOP;

  -- Reservas pendientes de ordenes terminadas: ya no se piden.
  WITH cerradas AS (
    SELECT op.id
      FROM public.pagos_operaciones op
      JOIN public.ordenes_pago o ON o.id = op.orden_id
     WHERE op.tipo = 'reservar' AND op.estado = 'pendiente' AND o.estado IN ('cancelada', 'expirada', 'reembolsada')
       FOR UPDATE OF op SKIP LOCKED
  )
  UPDATE public.pagos_operaciones op
     SET estado = 'fallo', resuelta_at = now(), respuesta = op.respuesta || '{"codigo": "orden_cerrada"}'::jsonb
    FROM cerradas c
   WHERE c.id = op.id;

  RETURN jsonb_build_object('expiradas', v_expiradas, 'canceladas', v_canceladas, 'alertas', v_alertas);
END
$$;

-- Como quien la llama (service_role, desde expire-confirmations): por eso mira la orden aqui y no con una
-- funcion interna. Una orden que aun no se ve (la venta se acaba de proteger) no cuenta como terminada.
CREATE OR REPLACE FUNCTION expire_stale_confirmations()
RETURNS INTEGER AS $$
DECLARE
  expired_count INTEGER;
BEGIN
  UPDATE sale_confirmations
  SET status = 'expired', updated_at = NOW()
  WHERE status = 'pending_confirmation'
    AND created_at < NOW() - INTERVAL '72 hours'
    AND (modo_cobro = 'directo' OR EXISTS (
          SELECT 1 FROM public.ordenes_pago o
           WHERE o.sale_confirmation_id = sale_confirmations.id
             AND o.estado IN ('cancelada', 'expirada', 'reembolsada')));
  GET DIAGNOSTICS expired_count = ROW_COUNT;
  RETURN expired_count;
END;
$$ LANGUAGE plpgsql;

-- CREATE OR REPLACE conserva los permisos.
DO $verify$
DECLARE
  rol text;
BEGIN
  FOREACH rol IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF has_function_privilege(rol, 'public.vencer_ordenes()', 'EXECUTE') <> (rol = 'service_role') THEN
      RAISE EXCEPTION 'pagos: EXECUTE de % sobre vencer_ordenes no es el esperado', rol;
    END IF;
  END LOOP;
  IF NOT (SELECT p.prosecdef AND p.proconfig @> ARRAY['search_path=""', 'lock_timeout=500ms']
            FROM pg_catalog.pg_proc p WHERE p.oid = 'public.vencer_ordenes()'::regprocedure) THEN
    RAISE EXCEPTION 'pagos: vencer_ordenes sin SECURITY DEFINER, search_path vacio o lock_timeout';
  END IF;
  IF NOT has_table_privilege('service_role', 'public.ordenes_pago', 'SELECT') THEN
    RAISE EXCEPTION 'pagos: service_role no puede leer ordenes_pago y expire_stale_confirmations fallaria';
  END IF;
END
$verify$;
