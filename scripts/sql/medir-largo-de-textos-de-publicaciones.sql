-- =============================================================================
-- Medicion de SOLO LECTURA: largo de los textos de products_services
--
-- Para que sirve: decidir con datos de produccion los topes de largo que hoy
-- solo pone la app (packages/shared/src/validators/product.ts y
-- apps/web/lib/media/validate-product-gallery.ts). El vendedor escribe esta
-- tabla por PostgREST con su sesion, con grants por columna, asi que un INSERT
-- o UPDATE directo se salta los topes de la app:
--   - titulo (la app corta en 120). Los RPC de venta lo copian en
--     messages.texto; con el tope de 2000 de messages (20261214004500), un
--     titulo de unos 1850 caracteres haria fallar los avisos de compra y venta
--     de ese producto.
--   - descripcion (5000), color (40) y las demas columnas de texto: viajan en
--     el feed, la busqueda y la ficha que ven los demas.
-- El arreglo propuesto es un CHECK de largo por columna. Un CHECK se exige en
-- cada INSERT y en cada UPDATE de la fila, aunque el UPDATE toque otra
-- columna: una sola fila vieja por encima del tope haria fallar su edicion,
-- sus contadores y su moderacion. Por eso el ultimo numero de las filas 10 a
-- 25 ("de mas de N") tiene que dar 0. La fila 23, el largo de cada URL de la
-- galeria, es el tope de 20261221193000; las demas, los de 20261214010500.
--
-- Como correrla: Supabase Studio > SQL Editor > pegar TODO > Run.
-- Es un solo SELECT: no escribe nada. La prueba
-- scripts/test-publicaciones-largo-de-textos-sql.ts la corre dentro de una
-- transaccion READ ONLY para garantizarlo.
-- Devuelve una fila por comprobacion. Copiar el resultado completo (exportar
-- como CSV o Markdown) y pegarlo en la sesion.
--
-- Lo que NO imprime, a proposito: ningun texto de publicacion o de perfil ni
-- ningun id. Solo conteos, largos, maximos, percentiles, nombres de columnas,
-- de CHECK y de triggers, y el primer y ultimo dia de la tabla.
-- =============================================================================
WITH
quien AS (
  SELECT current_user::text AS rol,
         (r.rolsuper OR r.rolbypassrls OR NOT c.relrowsecurity
          OR (pg_catalog.pg_has_role(current_user, c.relowner, 'USAGE')
              AND NOT c.relforcerowsecurity)) AS ve_todo
    FROM pg_catalog.pg_roles r
    CROSS JOIN pg_catalog.pg_class c
   WHERE r.rolname = current_user AND c.oid = 'public.products_services'::regclass
),
-- Topes propuestos: los de la app, o con margen donde la app no limita
-- (ubicacion es la etiqueta del mapa; categoria, tipo_entrega, estado y
-- gallery_layout son valores de lista de menos de 25 caracteres; el slug sale
-- del titulo y mide como mucho 127).
topes (n, columna, tope) AS (
  VALUES (10, 'titulo', 120), (11, 'titulo_en', 120),
         (12, 'descripcion', 5000), (13, 'descripcion_en', 5000),
         (14, 'color', 40), (15, 'ubicacion', 500),
         (16, 'categoria', 50), (17, 'tipo_entrega', 50), (18, 'estado', 50),
         (19, 'gallery_layout', 50), (20, 'slug', 200), (21, 'imagen_principal', 2048)
),
-- Un solo recorrido de la tabla. ::text por si alguna columna fuera un enum.
largos AS (
  SELECT v.columna, v.largo
    FROM public.products_services p
    CROSS JOIN LATERAL (VALUES
      ('titulo', char_length(p.titulo::text)),
      ('titulo_en', char_length(p.titulo_en::text)),
      ('descripcion', char_length(p.descripcion::text)),
      ('descripcion_en', char_length(p.descripcion_en::text)),
      ('color', char_length(p.color::text)),
      ('ubicacion', char_length(p.ubicacion::text)),
      ('categoria', char_length(p.categoria::text)),
      ('tipo_entrega', char_length(p.tipo_entrega::text)),
      ('estado', char_length(p.estado::text)),
      ('gallery_layout', char_length(p.gallery_layout::text)),
      ('slug', char_length(p.slug::text)),
      ('imagen_principal', char_length(p.imagen_principal::text))
    ) AS v (columna, largo)
),
por_columna AS (
  SELECT t.n, t.columna, t.tope,
         max(l.largo) AS maximo,
         percentile_disc(0.99) WITHIN GROUP (ORDER BY l.largo) AS p99,
         count(l.largo) FILTER (WHERE l.largo > t.tope) AS sobre
    FROM topes t
    LEFT JOIN largos l ON l.columna = t.columna
   GROUP BY t.n, t.columna, t.tope
),
tabla AS (
  SELECT count(*) AS filas, min(p.created_at) AS desde, max(p.created_at) AS hasta,
         -- Galeria: la app admite hasta 10 archivos de hasta 2048 caracteres.
         coalesce(max(cardinality(p.galeria_imagenes)), 0) AS archivos_max,
         count(*) FILTER (WHERE cardinality(p.galeria_imagenes) > 10) AS archivos_sobre,
         coalesce(max(char_length(array_to_string(p.galeria_imagenes, ''))), 0) AS galeria_max,
         count(*) FILTER (WHERE char_length(array_to_string(p.galeria_imagenes, '')) > 20480) AS galeria_sobre,
         -- gallery_sizes: la app guarda unos 300 caracteres con 10 archivos.
         coalesce(max(char_length(p.gallery_sizes::text)), 0) AS sizes_max,
         count(*) FILTER (WHERE char_length(p.gallery_sizes::text) > 2000) AS sizes_sobre
    FROM public.products_services p
),
urls AS (
  SELECT coalesce(max(char_length(u.url)), 0) AS url_max,
         count(*) FILTER (WHERE char_length(u.url) > 2048) AS url_sobre
    FROM public.products_services p
    CROSS JOIN LATERAL unnest(p.galeria_imagenes) AS u (url)
),
columnas AS (
  SELECT a.attname::text AS nombre, a.attnum,
         pg_catalog.format_type(a.atttypid, a.atttypmod) AS tipo
    FROM pg_catalog.pg_attribute a
   WHERE a.attrelid = 'public.products_services'::regclass AND a.attnum > 0 AND NOT a.attisdropped
),
medidas AS (
  SELECT c.nombre, c.attnum, c.tipo
    FROM columnas c
   WHERE c.nombre IN (SELECT columna FROM topes)
      OR c.nombre IN ('galeria_imagenes', 'gallery_sizes')
),
-- Privilegios efectivos (de tabla o de columna) sobre las columnas medidas.
privilegios AS (
  SELECT has_table_privilege('authenticated', 'public.products_services', 'INSERT') AS insert_tabla,
         has_table_privilege('authenticated', 'public.products_services', 'UPDATE') AS update_tabla,
         (SELECT string_agg(m.nombre, ', ' ORDER BY m.attnum) FROM medidas m
           WHERE has_column_privilege('authenticated', 'public.products_services'::regclass, m.attnum, 'INSERT')) AS inserta_en,
         (SELECT string_agg(m.nombre, ', ' ORDER BY m.attnum) FROM medidas m
           WHERE has_column_privilege('authenticated', 'public.products_services'::regclass, m.attnum, 'UPDATE')) AS actualiza_en,
         (SELECT string_agg(m.nombre, ', ' ORDER BY m.attnum) FROM medidas m
           WHERE has_column_privilege('anon', 'public.products_services'::regclass, m.attnum, 'INSERT')
              OR has_column_privilege('anon', 'public.products_services'::regclass, m.attnum, 'UPDATE')) AS anon_escribe
),
checks AS (
  SELECT string_agg(co.conname::text || CASE WHEN co.convalidated THEN '' ELSE ' (NOT VALID)' END,
                    ', ' ORDER BY co.conname::text COLLATE "C") AS lista
    FROM pg_catalog.pg_constraint co
   WHERE co.conrelid = 'public.products_services'::regclass AND co.contype = 'c'
),
-- Columnas medidas que ya aparecen dentro de un largo o un conteo en algun CHECK.
con_tope AS (
  SELECT string_agg(m.nombre, ', ' ORDER BY m.attnum) AS lista
    FROM medidas m
   WHERE EXISTS (
     SELECT 1 FROM pg_catalog.pg_constraint co
      WHERE co.conrelid = 'public.products_services'::regclass AND co.contype = 'c'
        AND pg_catalog.pg_get_constraintdef(co.oid)
            ~* ('(char_length|length|cardinality|array_to_string)\(\s*\(?\s*' || m.nombre || '\M'))
),
-- Disparan por orden alfabetico del nombre. Solo nombres: los argumentos de
-- un trigger pueden guardar llaves (webhooks del Dashboard).
disparadores AS (
  SELECT string_agg(tg.tgname::text, ', ' ORDER BY tg.tgname::text COLLATE "C") AS lista
    FROM pg_catalog.pg_trigger tg
   WHERE tg.tgrelid = 'public.products_services'::regclass AND NOT tg.tgisinternal
     AND (tg.tgtype::int & 1) <> 0          -- FOR EACH ROW
     AND (tg.tgtype::int & 2) <> 0          -- BEFORE
     AND (tg.tgtype::int & (4 | 16)) <> 0   -- INSERT o UPDATE
),
-- Contexto: los avisos de compra y venta llevan, ademas del titulo, el nombre
-- publico de quien los manda. Si el titulo tiene tope pero el nombre no, el
-- aviso todavia podria pasar de 2000.
nombres AS (
  SELECT coalesce(max(char_length(pr.nombre)), 0) AS nombre,
         coalesce(max(char_length(pr.nombre_negocio)), 0) AS negocio
    FROM public.profiles pr
)
SELECT n, comprobacion, resultado
  FROM (
    SELECT 1 AS n, 'corre como' AS comprobacion,
           q.rol || CASE WHEN q.ve_todo THEN ' (ve todas las filas de products_services)'
                         ELSE ' (NO ve todas las filas: la RLS recorta los conteos)' END AS resultado
      FROM quien q
    UNION ALL
    SELECT 2, 'products_services: filas y primer y ultimo dia',
           t.filas || ' filas; del ' || coalesce(to_char(t.desde, 'YYYY-MM-DD'), '-')
             || ' al ' || coalesce(to_char(t.hasta, 'YYYY-MM-DD'), '-')
      FROM tabla t
    UNION ALL
    SELECT 3, 'products_services: tamano en disco (tabla, indices y toast)',
           pg_catalog.pg_size_pretty(pg_catalog.pg_total_relation_size('public.products_services'))
    UNION ALL
    SELECT 4, 'migracion 20261214010500 (topes de largo) aplicada',
           CASE WHEN EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations
                              WHERE version = '20261214010500') THEN 'si' ELSE 'no' END
    UNION ALL
    SELECT 5, 'migracion 20261221193000 (tope por URL de la galeria) aplicada',
           CASE WHEN EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations
                              WHERE version = '20261221193000') THEN 'si' ELSE 'no' END
    UNION ALL
    SELECT c.n, c.columna || ': largo maximo / p99 / filas de mas de ' || c.tope,
           coalesce(c.maximo::text, '-') || ' / ' || coalesce(c.p99::text, '-') || ' / ' || c.sobre
      FROM por_columna c
    UNION ALL
    SELECT 22, 'galeria_imagenes: mas archivos en una publicacion / filas con mas de 10',
           t.archivos_max || ' / ' || t.archivos_sobre
      FROM tabla t
    UNION ALL
    SELECT 23, 'galeria_imagenes: URL mas larga / URLs de mas de 2048',
           u.url_max || ' / ' || u.url_sobre
      FROM urls u
    UNION ALL
    SELECT 24, 'galeria_imagenes: caracteres en total, maximo / filas de mas de 20480',
           t.galeria_max || ' / ' || t.galeria_sobre
      FROM tabla t
    UNION ALL
    SELECT 25, 'gallery_sizes: largo maximo en caracteres / filas de mas de 2000',
           t.sizes_max || ' / ' || t.sizes_sobre
      FROM tabla t
    UNION ALL
    SELECT 30, 'tipos de las columnas medidas',
           coalesce((SELECT string_agg(m.nombre || ' ' || m.tipo, ', ' ORDER BY m.attnum) FROM medidas m), '(ninguna)')
    UNION ALL
    SELECT 31, 'authenticated: INSERT de tabla / UPDATE de tabla',
           CASE WHEN p.insert_tabla THEN 'SI' ELSE 'no' END || ' / ' || CASE WHEN p.update_tabla THEN 'SI' ELSE 'no' END
      FROM privilegios p
    UNION ALL
    SELECT 32, 'authenticated puede INSERT en (columnas medidas)', coalesce(p.inserta_en, '(ninguna)')
      FROM privilegios p
    UNION ALL
    SELECT 33, 'authenticated puede UPDATE en (columnas medidas)', coalesce(p.actualiza_en, '(ninguna)')
      FROM privilegios p
    UNION ALL
    SELECT 34, 'anon puede INSERT o UPDATE en (columnas medidas)', coalesce(p.anon_escribe, '(ninguna)')
      FROM privilegios p
    UNION ALL
    SELECT 40, 'CHECK de products_services', coalesce(c.lista, '(ninguno)') FROM checks c
    UNION ALL
    SELECT 41, 'columnas medidas que ya tienen un CHECK de largo', coalesce(c.lista, '(ninguna)') FROM con_tope c
    UNION ALL
    SELECT 42, 'triggers BEFORE INSERT o UPDATE de products_services, en orden de disparo',
           coalesce(d.lista, '(ninguno)')
      FROM disparadores d
    UNION ALL
    SELECT 50, 'contexto: nombre de perfil mas largo / nombre de negocio mas largo',
           x.nombre || ' / ' || x.negocio
      FROM nombres x
  ) filas
 ORDER BY n;
