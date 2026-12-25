-- Reversión de 20261229000600_seguidores_de_sus_dos_lados.sql.
-- Hace falta antes de publicar una web que no use contar_seguidores: sin esto, la página de una tienda ajena diría 0.
-- No toca a quién sigue nadie.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER POLICY "Each side can view its store follows" ON public.store_follows TO public USING (true);
ALTER POLICY "Each side can view its store follows" ON public.store_follows RENAME TO "Anyone can view store follows";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER, MAINTAIN ON public.store_follows TO anon;
DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261229000600';

COMMIT;
