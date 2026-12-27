-- Reversión de 20261231000400_pagos_pausa_general. Se corre a mano, como postgres.
--
-- Quita la pausa general y devuelve pagos_fuera_de_banda al cuerpo de 20261217090300. A quien esté detenido por la pausa
-- no lo reactiva: sigue 'suspendida' con el motivo 'pausa_general' (o 'pausa_con_alerta', si se quedó al terminar una), y
-- vuelve uno por uno con pagos_reactivar_cuenta. Para que vuelvan todos, primero «Volver a permitirlos» en
-- /admin/pagos. La web no se toca: sin la tabla no enseña los botones.
--
-- Sin BEGIN/COMMIT a propósito: scripts/test-pago-al-recibir-sql.ts la corre dentro de su propia transacción. Fuera de
-- las pruebas va siempre envuelta en BEGIN; ... COMMIT;, con la fila 20261231000400 de
-- supabase_migrations.schema_migrations quitada en la misma transacción: sin eso la migración no se puede volver a
-- aplicar con scripts/apply-migration.mjs.

SET LOCAL lock_timeout = '5s';

DROP TRIGGER IF EXISTS pagos_guardia_pausa ON public.pagos_cuentas_vendedor;
DROP TRIGGER IF EXISTS pagos_guardia_pausa_alta ON public.pagos_cuentas_vendedor;
DROP FUNCTION IF EXISTS public.pagos_guardia_pausa();
DROP FUNCTION IF EXISTS public.pagos_pausar_todos(uuid, text);
DROP FUNCTION IF EXISTS public.pagos_reanudar_todos(uuid, text);
DROP TABLE IF EXISTS public.pagos_pausa_general;

CREATE OR REPLACE FUNCTION public.pagos_fuera_de_banda(p_orden_id uuid, p_evento text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_cuenta uuid;
BEGIN
  UPDATE public.pagos_cuentas_vendedor cv
     SET estado = 'suspendida',
         suspendida_motivo = CASE WHEN cv.estado = 'suspendida' THEN cv.suspendida_motivo ELSE 'fuera_de_banda' END,
         actualizada_at = now()
    FROM public.ordenes_pago o
   WHERE o.id = p_orden_id AND cv.proveedor = o.proveedor AND cv.cuenta_externa_id = o.cuenta_externa_id
  RETURNING cv.id INTO v_cuenta;
  PERFORM public.pagos_alertar('fuera_de_banda', p_orden_id, v_cuenta,
    jsonb_build_object('evento', public.pagos_hint_seguro(replace(p_evento, '.', '_'))));
END
$$;

NOTIFY pgrst, 'reload schema';
