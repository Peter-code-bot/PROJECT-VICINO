-- Pago al recibir: con un bloqueo entre las dos personas ya no se aparta el monto.
--
-- crear_orden_protegida no deja crear la orden si una bloqueo a la otra. Cuando el bloqueo llega despues, el comprador
-- todavia podia pagar esa orden: su banco le apartaba el monto hasta que venciera el plazo de una entrega que las dos
-- personas ya no pueden acordar.
--
--   pagos_iniciar_reserva  la misma regla, solo para una orden sin pagar. Contesta como si la orden no fuera suya:
--                          no dice que hay un bloqueo. Si el banco ya aparto y el aviso viene en camino, aqui la orden
--                          sigue sin pagar: la pantalla de pagar relee el pago antes de darlo por no disponible.
--
-- Lo demas queda igual: cancelar, el codigo de un pago ya apartado, reclamar y responder siguen con el bloqueo. Quien
-- ya habia recibido el formulario de la tarjeta todavia puede apartar el monto mientras la orden no venza, y
-- cancelarlo.
--
-- FRENO. Parte del cuerpo de 20261217090300. Si el vivo es otro, se detiene sin aplicar nada: hay que rehacer el
-- cambio sobre la definicion viva.
--
-- Sin BEGIN/COMMIT: scripts/apply-migration.mjs envuelve el archivo.
-- Reversion: docs/rollback/20261223234000_pagos_bloqueo_al_apartar_rollback.sql

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v_md5 text := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
                  WHERE p.oid = to_regprocedure('public.pagos_iniciar_reserva(uuid, uuid)'));
BEGIN
  IF v_md5 IS DISTINCT FROM '90c66f07dac65d0ea6c065293a2a8e91' THEN
    RAISE EXCEPTION 'pagos: el cuerpo vivo de pagos_iniciar_reserva no es el revisado (md5 %). No se aplica nada.', v_md5;
  END IF;
END
$freno$;

-- La operacion 'reservar' es la clave de idempotencia del PaymentIntent:
-- devuelve la pendiente u ok, y crea otra solo si no hay o si la ultima fallo
-- sin pago externo.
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
  -- Despues del estado: una orden que ya se pago o se cerro contesta lo mismo con bloqueo que sin el.
  IF EXISTS (SELECT 1 FROM public.user_blocks b
              WHERE (b.blocker_id = v_orden.buyer_id AND b.blocked_id = v_orden.seller_id)
                 OR (b.blocker_id = v_orden.seller_id AND b.blocked_id = v_orden.buyer_id)) THEN
    RAISE EXCEPTION 'pagos: orden no disponible' USING ERRCODE = 'PT404', HINT = 'orden_no_disponible';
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

-- CREATE OR REPLACE conserva los permisos: solo el servidor de pagos la ejecuta.
DO $verify$
DECLARE
  c_f CONSTANT text := 'public.pagos_iniciar_reserva(uuid, uuid)';
BEGIN
  IF has_function_privilege('anon', c_f, 'EXECUTE') OR has_function_privilege('authenticated', c_f, 'EXECUTE')
     OR NOT has_function_privilege('service_role', c_f, 'EXECUTE') THEN
    RAISE EXCEPTION 'pagos: permisos inesperados en %', c_f;
  END IF;
  IF (SELECT NOT p.prosecdef OR p.proconfig IS NULL OR NOT ('search_path=""' = ANY (p.proconfig))
        FROM pg_catalog.pg_proc p WHERE p.oid = c_f::regprocedure) THEN
    RAISE EXCEPTION 'pagos: % sin SECURITY DEFINER o sin search_path vacio', c_f;
  END IF;
END
$verify$;
