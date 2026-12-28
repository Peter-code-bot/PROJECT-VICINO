-- Reversion de 20261231005000_una_solicitud_se_publica_con_su_funcion.sql.
-- Deja la regla y el permiso como estaban el 28-dic-2026. No toca ninguna solicitud, y la web no cambia.
-- Se corre a mano como postgres, entera; se puede repetir.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER POLICY purchase_requests_insert ON public.purchase_requests
  WITH CHECK (
    (SELECT auth.uid()) IS NOT NULL
    AND buyer_id = (SELECT auth.uid())
    AND NOT (SELECT vicino_guard.cuenta_suspendida())
  );

GRANT INSERT ON public.purchase_requests TO authenticated;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231005000';

COMMIT;
