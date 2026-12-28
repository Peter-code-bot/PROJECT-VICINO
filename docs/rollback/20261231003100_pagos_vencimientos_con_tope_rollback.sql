-- Reversión de 20261231003100_pagos_vencimientos_con_tope. Se corre a mano, como postgres.
--
-- vencer_ordenes y pagos_por_vencer vuelven a sus cuerpos de 20261222120000 y 20261223235600: sin tope de tiempo, y con
-- las que ya fallaron mezcladas con las demás. Lo vencido y las alertas abiertas se quedan. Las funciones no se tocan.
--
-- Sin BEGIN/COMMIT a propósito: scripts/test-pago-al-recibir-sql.ts la corre dentro de su propia transacción. Fuera de
-- las pruebas va siempre envuelta en BEGIN; ... COMMIT;, con la fila 20261231003100 de
-- supabase_migrations.schema_migrations quitada en la misma transacción: sin eso la migración no se puede volver a
-- aplicar con scripts/apply-migration.mjs.

SET LOCAL lock_timeout = '5s';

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

CREATE OR REPLACE FUNCTION public.pagos_por_vencer(p_limite integer DEFAULT 20)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF coalesce((SELECT auth.role()), '') <> 'service_role' THEN
    RAISE EXCEPTION 'canal' USING ERRCODE = '42501', HINT = 'canal_de_servidor';
  END IF;
  RETURN (
    SELECT coalesce(jsonb_agg(jsonb_build_object('orden_id', v.id, 'proveedor', v.proveedor,
             'cuenta_externa_id', v.cuenta_externa_id, 'pago_externo_id', v.pago_externo_id)
             ORDER BY v.pagar_antes_de DESC, v.id), '[]'::jsonb)
      FROM (SELECT o.id, o.proveedor, o.cuenta_externa_id, o.pago_externo_id, o.pagar_antes_de
              FROM public.ordenes_pago o
             WHERE o.estado = 'pendiente_pago' AND o.pago_externo_id IS NOT NULL
               AND o.pagar_antes_de < now() + interval '2 minutes'
             ORDER BY o.pagar_antes_de DESC, o.id
             LIMIT greatest(1, least(coalesce(p_limite, 20), 100))) v);
END
$$;

NOTIFY pgrst, 'reload schema';
