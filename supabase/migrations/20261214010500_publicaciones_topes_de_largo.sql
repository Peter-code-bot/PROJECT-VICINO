-- Publicaciones: tope de largo en los textos que escribe el vendedor.
--
-- La app limita los textos de una publicacion
-- (packages/shared/src/validators/product.ts y
-- apps/web/lib/media/validate-product-gallery.ts), pero el vendedor escribe
-- products_services por PostgREST con su sesion y sus grants por columna: un
-- INSERT o UPDATE directo se saltaba esos topes, y la base no tenia ninguno.
--   - Los RPC de venta copian el titulo en messages.texto
--     (iniciar_conversacion, iniciar_confirmacion_venta y confirmar_venta).
--     Con el tope de 2000 de messages (20261214004500), un titulo de unos 1850
--     caracteres haria fallar con 23514 los avisos de compra y venta de ese
--     producto. Tambien lo copian las notificaciones de venta y de citas y el
--     terms_snapshot de sale_confirmations.
--   - Los textos viajan en el feed, la busqueda y la ficha que ven los demas.
-- Se reproduce en scripts/test-publicaciones-largo-de-textos-sql.ts; contra
-- produccion se mide con scripts/sql/medir-largo-de-textos-de-publicaciones.sql.
--
-- Topes: los de la app, o con margen donde la app no limita. char_length
-- cuenta caracteres y la app cuenta unidades UTF-16 (un emoji vale 2 alli),
-- asi que la base nunca rechaza lo que la app acepta.
--   titulo y titulo_en 120; descripcion y descripcion_en 5000; color 40.
--   ubicacion 500: la app no la limita, es la etiqueta del mapa (unos 100).
--   categoria, tipo_entrega, estado y gallery_layout 50: valores de lista de
--   menos de 25 caracteres.
--   slug 200: lo arma set_product_slug desde el titulo (127 como mucho).
--   imagen_principal 2048, como cada archivo de la galeria en la app.
--   galeria_imagenes: 10 archivos y 20480 caracteres en total (10 de 2048).
--   gallery_sizes: 2000 caracteres; la app guarda unos 300 con 10 archivos.
-- Valen para todos los roles, tambien service_role y los RPC SECURITY DEFINER.
-- NULL pasa, como en todo CHECK.
--
-- Van NOT VALID, como el tope de messages, pero un CHECK NOT VALID tambien se
-- exige en cada UPDATE de una fila vieja, aunque toque otra columna: esa fila
-- ya no podria editarse ni mover sus contadores. Por eso la migracion se
-- niega si alguna fila ya pasa de un tope. Si las hay, hay que decidir antes
-- que hacer con ellas. El VALIDATE puede ir despues, en otra migracion.
--
-- Sin BEGIN/COMMIT propio: scripts/apply-migration.mjs envuelve el archivo y
-- su fila del ledger en una sola transaccion. Idempotente.
-- Reversion: docs/rollback/20261214010500_publicaciones_topes_de_largo_rollback.sql

-- products_services queda cerrada desde el principio: entre la revision de
-- abajo y los CHECK no puede entrar una fila larga, y no hay que subir de
-- candado a mitad de camino. Tambien frena el feed mientras dura: un recorrido
-- de la tabla (fila 3 de la medicion). Si el candado no llega en 5 s, la
-- migracion falla sin cambiar nada y se reintenta.
SET LOCAL lock_timeout = '5s';
LOCK TABLE public.products_services IN ACCESS EXCLUSIVE MODE;

DO $topes$
DECLARE
  -- Nombre del CHECK y su condicion. La revision y el CHECK usan la misma
  -- condicion, asi que no pueden diferir.
  c_topes CONSTANT text[] := ARRAY[
    ['products_services_titulo_hasta_120',            'char_length(titulo) <= 120'],
    ['products_services_titulo_en_hasta_120',         'char_length(titulo_en) <= 120'],
    ['products_services_descripcion_hasta_5000',      'char_length(descripcion) <= 5000'],
    ['products_services_descripcion_en_hasta_5000',   'char_length(descripcion_en) <= 5000'],
    ['products_services_color_hasta_40',              'char_length(color) <= 40'],
    ['products_services_ubicacion_hasta_500',         'char_length(ubicacion) <= 500'],
    ['products_services_categoria_hasta_50',          'char_length(categoria) <= 50'],
    ['products_services_tipo_entrega_hasta_50',       'char_length(tipo_entrega) <= 50'],
    ['products_services_estado_hasta_50',             'char_length(estado) <= 50'],
    ['products_services_gallery_layout_hasta_50',     'char_length(gallery_layout) <= 50'],
    ['products_services_slug_hasta_200',              'char_length(slug) <= 200'],
    ['products_services_imagen_principal_hasta_2048', 'char_length(imagen_principal) <= 2048'],
    ['products_services_galeria_hasta_10_archivos',   'cardinality(galeria_imagenes) <= 10'],
    ['products_services_galeria_hasta_20480',         'char_length(array_to_string(galeria_imagenes, '''')) <= 20480'],
    ['products_services_gallery_sizes_hasta_2000',    'char_length(gallery_sizes::text) <= 2000']
  ];
  v_conteos bigint[];
  v_fuera text;
  v_faltan text;
BEGIN
  -- Premisa: ninguna fila pasa de un tope. Un solo recorrido de la tabla; un
  -- CHECK solo rechaza cuando su condicion da false, y aqui tambien.
  EXECUTE format('SELECT ARRAY[%s]::bigint[] FROM public.products_services',
                 (SELECT string_agg(format('count(*) FILTER (WHERE NOT (%s))', c_topes[i][2]), ', ' ORDER BY i)
                    FROM generate_subscripts(c_topes, 1) AS i))
    INTO v_conteos;
  SELECT string_agg(format('%s (%s)', c_topes[i][1], v_conteos[i]), ', ' ORDER BY i)
    INTO v_fuera
    FROM generate_subscripts(c_topes, 1) AS i
   WHERE v_conteos[i] > 0;
  IF v_fuera IS NOT NULL THEN
    RAISE EXCEPTION 'products_services tiene filas por encima del tope en: %. Con el CHECK fallaria cualquier UPDATE de esas filas. Ver el encabezado de 20261214010500.', v_fuera;
  END IF;

  FOR i IN 1 .. array_length(c_topes, 1) LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint
                    WHERE conrelid = 'public.products_services'::regclass
                      AND conname = c_topes[i][1]) THEN
      EXECUTE format('ALTER TABLE public.products_services ADD CONSTRAINT %I CHECK (%s) NOT VALID',
                     c_topes[i][1], c_topes[i][2]);
    END IF;
  END LOOP;

  -- Verificacion: si falta alguno, la migracion entera se revierte.
  SELECT string_agg(c_topes[i][1], ', ' ORDER BY i)
    INTO v_faltan
    FROM generate_subscripts(c_topes, 1) AS i
   WHERE NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint
                      WHERE conrelid = 'public.products_services'::regclass
                        AND conname = c_topes[i][1] AND contype = 'c');
  IF v_faltan IS NOT NULL THEN
    RAISE EXCEPTION 'faltan topes de largo en products_services: %', v_faltan;
  END IF;
END;
$topes$;
