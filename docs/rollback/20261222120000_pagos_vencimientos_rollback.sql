-- Reversion de 20261222120000_pagos_vencimientos. Se corre a mano, como postgres.
--
-- Devuelve vencer_ordenes al cuerpo de 20261217090300 y expire_stale_confirmations al de 20261217090500.
-- No hace falta revertir Edge: pagos-trabajador acepta las dos formas de "alertas".
--
-- Sin BEGIN/COMMIT a proposito: scripts/test-pago-al-recibir-sql.ts la corre dentro de su propia
-- transaccion. En psql, envolverla en BEGIN; ... COMMIT;.

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.vencer_ordenes()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_id        uuid;
  v_orden     public.ordenes_pago%ROWTYPE;
  v_expiradas integer := 0;
  v_canceladas integer := 0;
  v_alertas   integer := 0;
BEGIN
  IF coalesce((SELECT auth.role()), '') <> 'service_role' THEN
    RAISE EXCEPTION 'canal' USING ERRCODE = '42501', HINT = 'canal_de_servidor';
  END IF;

  -- pendiente_pago vencida -> expirada (+ anular si hay pago externo).
  FOR v_id IN SELECT o.id FROM public.ordenes_pago o
               WHERE o.estado = 'pendiente_pago' AND o.pagar_antes_de < now()
               ORDER BY o.pagar_antes_de LIMIT 200 LOOP
    v_orden := public.pagos_bloquear_orden(v_id);
    IF v_orden.estado = 'pendiente_pago' AND v_orden.pagar_antes_de < now() THEN
      PERFORM public.pagos_cambiar_estado(v_id, 'pendiente_pago', 'expirada', 'orden.expirada');
      IF v_orden.pago_externo_id IS NOT NULL THEN
        PERFORM public.pagos_crear_operacion(v_id, 'anular', v_orden.monto_autorizado, NULL, interval '0');
      END IF;
      v_expiradas := v_expiradas + 1;
    END IF;
  END LOOP;

  -- autorizada sin entrega a tiempo -> cancelada + anular.
  FOR v_id IN SELECT o.id FROM public.ordenes_pago o
               WHERE o.estado = 'autorizada' AND o.entregar_antes_de < now()
               ORDER BY o.entregar_antes_de LIMIT 200 LOOP
    v_orden := public.pagos_bloquear_orden(v_id);
    IF v_orden.estado = 'autorizada' AND v_orden.entregar_antes_de < now() AND NOT EXISTS (
         SELECT 1 FROM public.ordenes_codigo_entrega c WHERE c.orden_id = v_id AND c.verificado_at IS NOT NULL) THEN
      PERFORM public.pagos_cambiar_estado(v_id, 'autorizada', 'cancelada', 'entrega.vencida');
      IF v_orden.pago_externo_id IS NOT NULL THEN
        PERFORM public.pagos_crear_operacion(v_id, 'anular', v_orden.monto_autorizado, NULL, interval '0');
      END IF;
      v_canceladas := v_canceladas + 1;
    END IF;
  END LOOP;

  -- captura_pendiente sin cambios hace mas de 10 min: alerta, nunca anula.
  FOR v_id IN SELECT o.id FROM public.ordenes_pago o
               WHERE o.estado = 'captura_pendiente' AND o.actualizada_at < now() - interval '10 minutes' LOOP
    IF public.pagos_alertar('captura_atascada', v_id) THEN
      v_alertas := v_alertas + 1;
    END IF;
  END LOOP;

  -- Viva sin captura y cerca del vencimiento de la autorizacion.
  FOR v_id IN SELECT o.id FROM public.ordenes_pago o
               WHERE o.estado IN ('autorizada', 'captura_pendiente', 'captura_fallida', 'en_disputa')
                 AND o.monto_capturado = 0
                 AND o.vence_autorizacion_at - interval '6 hours' < now() LOOP
    IF public.pagos_alertar('autorizacion_por_vencer', v_id) THEN
      v_alertas := v_alertas + 1;
    END IF;
  END LOOP;

  -- Reservas pendientes de ordenes terminadas: ya no se piden.
  UPDATE public.pagos_operaciones op
     SET estado = 'fallo', resuelta_at = now(), respuesta = op.respuesta || '{"codigo": "orden_cerrada"}'::jsonb
    FROM public.ordenes_pago o
   WHERE o.id = op.orden_id AND op.tipo = 'reservar' AND op.estado = 'pendiente'
     AND o.estado IN ('cancelada', 'expirada', 'reembolsada');

  RETURN jsonb_build_object('expiradas', v_expiradas, 'canceladas', v_canceladas, 'alertas', v_alertas);
END
$$;

CREATE OR REPLACE FUNCTION expire_stale_confirmations()
RETURNS INTEGER AS $$
DECLARE
  expired_count INTEGER;
BEGIN
  UPDATE sale_confirmations
  SET status = 'expired', updated_at = NOW()
  WHERE status = 'pending_confirmation'
    AND created_at < NOW() - INTERVAL '72 hours'
    AND modo_cobro = 'directo';
  GET DIAGNOSTICS expired_count = ROW_COUNT;
  RETURN expired_count;
END;
$$ LANGUAGE plpgsql;
