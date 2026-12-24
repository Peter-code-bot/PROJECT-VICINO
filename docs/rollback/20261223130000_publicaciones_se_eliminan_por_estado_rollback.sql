-- Reversion de 20261223130000_publicaciones_se_eliminan_por_estado.sql
--
-- Devuelve el permiso y la condicion que tenia la politica (20260602000001), y quita la fila del
-- registro. No toca ninguna publicacion. La app no necesita esta reversion para funcionar.
--
-- Se corre a mano como postgres, entera. Se puede correr dos veces.

BEGIN;

SET LOCAL lock_timeout = '5s';

GRANT DELETE ON public.products_services TO authenticated;

ALTER POLICY "Sellers can delete own products" ON public.products_services
  USING ((SELECT auth.uid()) = creador_id);

COMMENT ON POLICY "Sellers can delete own products" ON public.products_services IS NULL;

DELETE FROM supabase_migrations.schema_migrations
 WHERE version = '20261223130000';

COMMIT;
