-- Una solicitud publicada se cierra, y nada mas.
--
--   permiso      quien usa la app escribe solo el estado de una solicitud. Lo demas queda como se publico.
--   regla        la escribe quien la pidio, mientras sigue abierta, y solo para dejarla cerrada. Con la cuenta suspendida, no.
--
-- Vencerlas es de la tarea expire-purchase-requests, que corre como postgres, y publicarlas de create_purchase_request_v2. Ni esas
-- dos ni service_role pasan por aqui.
--
-- ORDEN CON LA WEB: ninguno. closePurchaseRequest ya manda solo { status: 'closed' } y pide que siga abierta. Editar una solicitud
-- no existe en la app; si se hace, va por una funcion propia o con su permiso de columna.
--
-- FRENO. purchase_requests_update tiene que ser la unica regla de escritura de la tabla, y seguir mirando la cuenta suspendida.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261231002100_una_solicitud_solo_se_cierra_rollback.sql
-- Prueba: scripts/test-solicitud-solo-se-cierra-sql.ts

SET LOCAL lock_timeout = '5s';

DO $freno$
BEGIN
  IF (SELECT array_agg(p.policyname::text) FROM pg_catalog.pg_policies p
       WHERE p.schemaname = 'public' AND p.tablename = 'purchase_requests' AND p.permissive = 'PERMISSIVE' AND p.cmd IN ('UPDATE', 'ALL'))
     IS DISTINCT FROM ARRAY['purchase_requests_update']
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policies p
                     WHERE p.schemaname = 'public' AND p.tablename = 'purchase_requests' AND p.policyname = 'purchase_requests_update'
                       AND p.qual LIKE '%buyer_id%' AND p.with_check LIKE '%buyer_id%' AND p.with_check LIKE '%cuenta_suspendida%') THEN
    RAISE EXCEPTION 'solicitudes: las reglas de escritura no son las revisadas. No se aplica nada.';
  END IF;
END
$freno$;

ALTER POLICY purchase_requests_update ON public.purchase_requests
  USING (buyer_id = (SELECT auth.uid()) AND status = 'open'::public.request_status)
  WITH CHECK (
    buyer_id = (SELECT auth.uid())
    AND status = 'closed'::public.request_status
    AND NOT (SELECT vicino_guard.cuenta_suspendida())
  );

-- Quitar el permiso de la tabla quita tambien los de sus columnas.
REVOKE UPDATE ON public.purchase_requests FROM PUBLIC, anon, authenticated;
GRANT UPDATE (status) ON public.purchase_requests TO authenticated;

DO $despues$
BEGIN
  IF (SELECT array_agg(a.attname::text) FROM pg_catalog.pg_attribute a
       WHERE a.attrelid = 'public.purchase_requests'::regclass AND a.attnum > 0 AND NOT a.attisdropped
         AND has_column_privilege('authenticated', a.attrelid, a.attnum, 'UPDATE')) IS DISTINCT FROM ARRAY['status']
     OR has_any_column_privilege('anon', 'public.purchase_requests', 'UPDATE')
     OR NOT has_table_privilege('service_role', 'public.purchase_requests', 'UPDATE')
     OR NOT (SELECT c.relrowsecurity FROM pg_catalog.pg_class c WHERE c.oid = 'public.purchase_requests'::regclass) THEN
    RAISE EXCEPTION 'solicitudes: los permisos no quedaron como deben. No se aplica nada.';
  END IF;
END
$despues$;
