-- Reversion de 20261206220000_publicaciones_topes_de_largo.sql
--
-- Quita de products_services los topes de largo. Las publicaciones no se
-- tocan. OJO: esto reabre el hueco: un INSERT o UPDATE directo por PostgREST
-- vuelve a meter textos de cualquier largo, y un titulo de unos 1850
-- caracteres vuelve a poder romper los avisos de compra y venta.
--
-- Reversion parcial, si solo estorba un tope: basta su DROP CONSTRAINT. Para
-- moverlo (por ejemplo, ubicacion de 500 a 800) no hace falta revertir todo:
-- una migracion nueva quita ese CHECK y lo pone con el numero nuevo.
--
-- Correr en el SQL Editor como postgres. Despues, si se quiere volver a aplicar
-- la migracion con scripts/apply-migration.mjs, hay que borrar su fila del
-- ledger (la herramienta se niega a reaplicar una version):
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261206220000';
BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE public.products_services
  DROP CONSTRAINT IF EXISTS products_services_titulo_hasta_120,
  DROP CONSTRAINT IF EXISTS products_services_titulo_en_hasta_120,
  DROP CONSTRAINT IF EXISTS products_services_descripcion_hasta_5000,
  DROP CONSTRAINT IF EXISTS products_services_descripcion_en_hasta_5000,
  DROP CONSTRAINT IF EXISTS products_services_color_hasta_40,
  DROP CONSTRAINT IF EXISTS products_services_ubicacion_hasta_500,
  DROP CONSTRAINT IF EXISTS products_services_categoria_hasta_50,
  DROP CONSTRAINT IF EXISTS products_services_tipo_entrega_hasta_50,
  DROP CONSTRAINT IF EXISTS products_services_estado_hasta_50,
  DROP CONSTRAINT IF EXISTS products_services_gallery_layout_hasta_50,
  DROP CONSTRAINT IF EXISTS products_services_slug_hasta_200,
  DROP CONSTRAINT IF EXISTS products_services_imagen_principal_hasta_2048,
  DROP CONSTRAINT IF EXISTS products_services_galeria_hasta_10_archivos,
  DROP CONSTRAINT IF EXISTS products_services_galeria_hasta_20480,
  DROP CONSTRAINT IF EXISTS products_services_gallery_sizes_hasta_2000;

COMMIT;
