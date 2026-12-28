-- Reversion de 20261231001400_ultima_conexion_no_publica.sql: devuelve la lectura de la columna. No toca datos.
BEGIN;
SET LOCAL lock_timeout = '5s';
GRANT SELECT (last_seen_at) ON public.profiles TO anon, authenticated;
DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231001400';
COMMIT;
