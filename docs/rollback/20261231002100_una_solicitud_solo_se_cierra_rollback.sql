-- Reversion de 20261231002100_una_solicitud_solo_se_cierra.sql.
-- Deja la regla y los permisos como estaban el 28-dic-2026. No toca ninguna solicitud, y la web no cambia.
-- Se corre a mano como postgres, entera; se puede repetir.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER POLICY purchase_requests_update ON public.purchase_requests
  USING (buyer_id = auth.uid())
  WITH CHECK (buyer_id = auth.uid() AND NOT (SELECT vicino_guard.cuenta_suspendida()));

REVOKE UPDATE ON public.purchase_requests FROM authenticated;
GRANT UPDATE ON public.purchase_requests TO authenticated;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231002100';

COMMIT;
