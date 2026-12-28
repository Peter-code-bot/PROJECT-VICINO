-- Reversión de 20261226000300_decidir_verificacion_permisos.sql.
-- Va antes de volver a una web anterior a aprobar_verificacion_con_fotos y rechazar_verificacion_con_fotos.
-- Solo devuelve el permiso. Se puede correr dos veces.

BEGIN;

SET LOCAL lock_timeout = '5s';

GRANT EXECUTE ON FUNCTION public.approve_verification_atomic(uuid, uuid), public.reject_verification_atomic(uuid, text)
  TO authenticated;
DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261226000300';

COMMIT;
