-- Publicaciones: tope de 2048 caracteres por URL de la galeria.
--
-- La app admite hasta 2048 caracteres en cada URL de la galeria
-- (apps/web/lib/media/validate-product-gallery.ts). La base ya limita la
-- galeria a 10 archivos y 20480 caracteres en total (20261214010500); aqui
-- limita tambien cada URL, para todos los roles.
--
-- Un CHECK no admite subconsultas (unnest). La condicion convierte la galeria
-- a varchar(2048)[]: una conversion explicita recorta a 2048 cada elemento mas
-- largo, sin error, asi que el resultado solo es igual al original si ninguna
-- URL pasa del tope. Solo compara: lo que se guarda no cambia. Vale tambien
-- con elementos NULL, varias dimensiones o indices que no empiezan en 1; NULL
-- y la galeria vacia pasan. varchar(n) cuenta caracteres y la app cuenta
-- unidades UTF-16 (un emoji vale 2 alli), asi que la base nunca rechaza lo que
-- la app acepta.
--
-- El CHECK entra validado: ADD CONSTRAINT revisa todas las filas con la tabla
-- cerrada. Si alguna ya trae una URL mas larga, falla con 23514 y no cambia
-- nada. Cuantas hay lo dice la fila 23 de
-- scripts/sql/medir-largo-de-textos-de-publicaciones.sql: tiene que dar 0.
-- Se prueba en scripts/test-publicaciones-largo-de-textos-sql.ts.
--
-- Sin BEGIN/COMMIT propio: scripts/apply-migration.mjs envuelve el archivo y
-- su fila del ledger en una sola transaccion. Idempotente.
-- Reversion: docs/rollback/20261221193000_publicaciones_tope_por_url_de_galeria_rollback.sql

-- El ALTER cierra products_services mientras la recorre (su tamano, en la fila
-- 3 de la medicion): ese rato tambien frena el feed, la ficha y las escrituras
-- en tablas con una FK a ella. Si el candado no llega en 5 s, la migracion
-- falla sin cambiar nada y se reintenta.
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.products_services
  DROP CONSTRAINT IF EXISTS products_services_galeria_url_hasta_2048,
  ADD CONSTRAINT products_services_galeria_url_hasta_2048
    CHECK (galeria_imagenes = galeria_imagenes::varchar(2048)[]::text[]);
