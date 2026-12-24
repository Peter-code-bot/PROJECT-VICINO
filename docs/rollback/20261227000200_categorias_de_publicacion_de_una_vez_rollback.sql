-- Reversión de 20261227000200_categorias_de_publicacion_de_una_vez.sql.
-- No hace falta cambiar la web: sin la función guarda las categorías como antes. Las ya guardadas se quedan.

BEGIN;

DROP FUNCTION IF EXISTS public.cambiar_categorias_de_publicacion(uuid, text[]);
DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261227000200';

NOTIFY pgrst, 'reload schema';

COMMIT;
