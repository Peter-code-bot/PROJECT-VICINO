-- Reversión de 20261228000900_citas_dentro_del_horario.sql: quita la regla. Las otras reglas de las citas y las citas
-- guardadas se quedan como están. Se puede correr dos veces, y volver a aplicar la migración después.

BEGIN;

SET LOCAL lock_timeout = '5s';

DROP POLICY IF EXISTS "Citas dentro del horario" ON public.appointments;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261228000900';

COMMIT;
