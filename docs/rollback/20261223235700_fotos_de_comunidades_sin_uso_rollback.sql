-- Reversion de 20261223235700_fotos_de_comunidades_sin_uso.
--
-- Quita la funcion. Antes, la web sin la tarea diaria: sin la funcion, la tarea solo avisa en
-- Sentry y no quita nada. Los dos indices se quedan: tambien los usa 20261223230000. No devuelve
-- los archivos que la limpieza ya quito. Se puede repetir.

BEGIN;

SET LOCAL lock_timeout = '5s';

DROP FUNCTION IF EXISTS public.fotos_de_comunidad_sin_uso(integer);

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261223235700';

COMMIT;

NOTIFY pgrst, 'reload schema';
