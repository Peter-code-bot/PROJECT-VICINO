-- Pago al recibir: antes de vencer una orden sin pagar se pregunta como va su pago.
--
-- La orden deja pendiente_pago cuando llega el aviso del proveedor o cuando la pantalla de pagar relee el pago. Si el
-- aviso se pierde y la persona ya cerro la pantalla, la orden vencia con el monto apartado: el banco lo soltaba y la
-- compra se perdia.
--
--   pagos_por_vencer  nueva, de solo lectura y solo para el servidor: las ordenes sin pagar que ya tienen un pago y
--                     vencen en los proximos dos minutos, o ya vencieron. pagos-trabajador relee el pago de cada una,
--                     lo aplica como cualquier evento y despues llama a vencer_ordenes.
--
-- Va antes que pagos-trabajador: sin ella, el trabajador nuevo hace todo lo demas, pero contesta con error y no deja
-- latido.
--
-- Sin BEGIN/COMMIT: scripts/apply-migration.mjs envuelve el archivo.
-- Reversion: docs/rollback/20261223235600_pagos_por_vencer_rollback.sql

-- Los dos minutos dan dos o tres intentos si el proveedor no contesta, y cubren a la que vence entre esta lista y
-- vencer_ordenes. La de plazo mas nuevo va primero: asi una vieja que no puede vencer no les quita el lugar.
CREATE FUNCTION public.pagos_por_vencer(p_limite integer DEFAULT 20)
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

REVOKE ALL ON FUNCTION public.pagos_por_vencer(integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.pagos_por_vencer(integer) TO service_role;

DO $verify$
DECLARE
  c_f CONSTANT text := 'public.pagos_por_vencer(integer)';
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
