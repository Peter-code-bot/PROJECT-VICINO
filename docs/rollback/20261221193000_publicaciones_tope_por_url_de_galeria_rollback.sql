-- Reversion de 20261221193000_publicaciones_tope_por_url_de_galeria.sql
--
-- Quita de products_services el tope de 2048 caracteres por URL de la galeria.
-- Las publicaciones no se tocan, y siguen los topes de 20261214010500: 10
-- archivos y 20480 caracteres en total.
--
-- Correr en el SQL Editor como postgres. Despues, si se quiere volver a aplicar
-- la migracion con scripts/apply-migration.mjs, hay que borrar su fila del
-- ledger (la herramienta se niega a reaplicar una version):
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261221193000';
BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE public.products_services
  DROP CONSTRAINT IF EXISTS products_services_galeria_url_hasta_2048;

COMMIT;
