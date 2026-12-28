-- Reversión de 20261227000400_comunidades_invitacion_pide_aprobacion.sql.
-- No hace falta cambiar la web: sin la función, la página de la invitación se ve como antes. Los enlaces no cambian.

BEGIN;

DROP FUNCTION IF EXISTS public.invitacion_pide_aprobacion(text);
DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261227000400';

NOTIFY pgrst, 'reload schema';

COMMIT;
