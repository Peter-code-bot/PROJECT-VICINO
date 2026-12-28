-- Reversión de 20261229000500_contar_seguidores.sql.
-- Antes va la reversión de 20261229000600, si está puesta. Después, publicar la web anterior: la que usa esta función
-- enseña «—» en los dos números mientras no exista.
-- No toca a quién sigue nadie.

BEGIN;

DROP FUNCTION public.contar_seguidores(uuid);
DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261229000500';

NOTIFY pgrst, 'reload schema';

COMMIT;
