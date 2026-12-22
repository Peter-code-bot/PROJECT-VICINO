-- Reversion de 20261223234000_pagos_bloqueo_al_apartar. Se corre a mano, como postgres.
--
-- Devuelve pagos_iniciar_reserva al cuerpo de 20261217090300: una orden creada antes de un bloqueo se puede pagar.
--
-- Sin BEGIN/COMMIT a proposito: scripts/test-pago-al-recibir-sql.ts la corre dentro de su propia
-- transaccion. En psql, envolverla en BEGIN; ... COMMIT;.

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.pagos_iniciar_reserva(p_orden_id uuid, p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_orden  public.ordenes_pago%ROWTYPE;
  v_cuenta public.pagos_cuentas_vendedor%ROWTYPE;
  v_op     public.pagos_operaciones%ROWTYPE;
  v_id     uuid;
BEGIN
  IF coalesce((SELECT auth.role()), '') <> 'service_role' THEN
    RAISE EXCEPTION 'canal' USING ERRCODE = '42501', HINT = 'canal_de_servidor';
  END IF;
  IF p_user_id IS NULL OR NOT EXISTS (
       SELECT 1 FROM public.ordenes_pago o WHERE o.id = p_orden_id AND o.buyer_id = p_user_id) THEN
    RAISE EXCEPTION 'pagos: orden no disponible' USING ERRCODE = 'PT404', HINT = 'orden_no_disponible';
  END IF;
  v_orden := public.pagos_bloquear_orden(p_orden_id);
  IF v_orden.id IS NULL OR v_orden.buyer_id IS DISTINCT FROM p_user_id THEN
    RAISE EXCEPTION 'pagos: orden no disponible' USING ERRCODE = 'PT404', HINT = 'orden_no_disponible';
  END IF;
  IF v_orden.estado <> 'pendiente_pago' THEN
    RAISE EXCEPTION 'pagos: estado no permite' USING ERRCODE = 'PT409', HINT = 'estado_no_permite';
  END IF;
  SELECT * INTO v_cuenta FROM public.pagos_cuentas_vendedor cv WHERE cv.user_id = v_orden.seller_id;
  IF NOT FOUND OR v_cuenta.proveedor IS DISTINCT FROM v_orden.proveedor
     OR v_cuenta.cuenta_externa_id IS DISTINCT FROM v_orden.cuenta_externa_id
     OR v_cuenta.estado <> 'activa' OR NOT v_cuenta.puede_cobrar THEN
    RAISE EXCEPTION 'pagos: cobro suspendido' USING ERRCODE = 'PT409', HINT = 'cobro_suspendido';
  END IF;

  SELECT * INTO v_op FROM public.pagos_operaciones op
   WHERE op.orden_id = p_orden_id AND op.tipo = 'reservar'
   ORDER BY op.creada_at DESC, op.id DESC LIMIT 1;
  IF NOT FOUND OR (v_op.estado = 'fallo' AND v_orden.pago_externo_id IS NULL) THEN
    v_id := public.pagos_crear_operacion(p_orden_id, 'reservar', v_orden.monto_autorizado, p_user_id);
  ELSE
    v_id := v_op.id;
  END IF;

  RETURN jsonb_build_object('operacion_id', v_id, 'monto', v_orden.monto_autorizado,
    'comision', v_orden.comision_vicino, 'cuenta_externa_id', v_orden.cuenta_externa_id,
    'pago_externo_id', v_orden.pago_externo_id, 'estado_orden', v_orden.estado);
END
$$;
