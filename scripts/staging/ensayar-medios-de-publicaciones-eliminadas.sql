-- Ensayo en STAGING de 20261224000000_medios_de_publicaciones_eliminadas.sql
-- STAGING ONLY: nunca contra produccion.
--
-- Una sola transaccion que termina en ROLLBACK: no deja nada escrito, ni la migracion, ni la
-- tarea programada, ni los datos inventados. Corre como postgres (SQL Editor del staging o la
-- Management API). Cada paso revienta con un mensaje claro si no da lo esperado: si la
-- consulta termina sin error y devuelve la fila PASS, paso todo.
--
--   A. El cuerpo exacto de la migracion. scripts/test-medios-de-publicaciones-eliminadas-sql.ts
--      comprueba que sea identico al del archivo, y corre este guion entero en PGlite.
--      Si el staging ya la tiene aplicada da igual: se puede repetir.
--   B. La linea base: lo que la lista ya ve en el staging, para comparar por diferencia.
--   C. Datos inventados: siete publicaciones de una cuenta que no existe (ids 00e2...) y
--      ocho archivos en product-media. Se escriben con session_replication_role = replica,
--      o sea sin disparadores ni llaves foraneas: asi no hacen falta usuarios de verdad, no
--      sale ningun aviso y se puede poner un updated_at de hace 40 dias (con los disparadores
--      puestos, products_updated_at lo pisa con la hora de hoy). Si el staging no dejara a
--      postgres cambiar ese parametro, el guion falla ahi mismo y no escribe nada.
--   D. La lista dice lo esperado de cada archivo, la cuenta sube justo lo esperado y deja su
--      renglon, un plazo menor de 30 dias se rechaza, y despues de llamar a las dos funciones
--      los archivos y las publicaciones del ensayo siguen exactamente como estaban.
--
-- Lo esperado:
--   0011  eliminada hace 40 dias, sin nada  -> foto, video y portada del video: 3 candidatos
--   0012  eliminada hace 40 dias, con venta -> retenido por venta
--   0013  eliminada hace 40 dias, reportada -> retenido por reporte
--   0014  eliminada hace 40 dias; su foto tambien esta en la 0015, viva -> otra_publicacion
--   0016  eliminada hace 5 dias             -> no sale: no ha pasado el plazo
--   0017  eliminada hace 40 dias; su foto esta en la carpeta de otra cuenta -> ruta_ajena
BEGIN;

-- A. La migracion --------------------------------------------------------------
-- >>> cuerpo de 20261224000000
SET LOCAL lock_timeout = '5s';

CREATE SCHEMA IF NOT EXISTS limpieza_privada;
REVOKE ALL ON SCHEMA limpieza_privada FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS limpieza_privada.conteos_de_medios (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  contado_en       timestamptz NOT NULL DEFAULT now(),
  plazo            interval NOT NULL,
  -- Publicaciones eliminadas hace mas del plazo con al menos un archivo en el almacen.
  publicaciones    integer NOT NULL,
  archivos         integer NOT NULL,
  bytes            bigint NOT NULL,
  candidatos       integer NOT NULL,
  bytes_candidatos bigint NOT NULL,
  -- Archivos retenidos por cada motivo. Uno con dos motivos cuenta en los dos.
  retenidos        jsonb NOT NULL
);
ALTER TABLE limpieza_privada.conteos_de_medios ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE limpieza_privada.conteos_de_medios FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON TABLE limpieza_privada.conteos_de_medios IS
  'Un renglon por cada vez que se contaron los archivos de publicaciones eliminadas. Solo conteos: ni rutas ni cuentas.';

-- STABLE: el motor no le deja escribir.
CREATE OR REPLACE FUNCTION limpieza_privada.medios_de_publicaciones_eliminadas(
  p_plazo interval DEFAULT interval '30 days'
)
RETURNS TABLE (
  ruta            text,
  bytes           bigint,
  vendedor_id     uuid,
  publicaciones   uuid[],
  eliminada_desde timestamptz,
  retenido_por    text[]
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $fn$
BEGIN
  IF p_plazo IS NULL OR p_plazo < interval '30 days' THEN
    RAISE EXCEPTION 'el plazo es de 30 dias como minimo' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles r
                  WHERE r.rolname = current_user AND (r.rolsuper OR r.rolbypassrls)) THEN
    RAISE EXCEPTION 'esta lista solo vale con un rol que lee todas las filas' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH publicaciones_todas AS (
    SELECT p.id, p.creador_id, p.updated_at, p.is_hidden, p.galeria_imagenes, p.imagen_principal,
           coalesce(p.estatus = 'eliminado' AND p.updated_at < now() - p_plazo, false) AS vencida
      FROM public.products_services p
  ),
  -- Cada ruta de product-media a la que apunta cada publicacion.
  enlaces AS (
    SELECT p.id, p.creador_id, p.updated_at, p.vencida,
           substring(u.url FROM '/product-media/([^?#]+)') AS archivo
      FROM publicaciones_todas p
     CROSS JOIN LATERAL unnest(coalesce(p.galeria_imagenes, '{}'::text[]) || p.imagen_principal) AS u(url)
  ),
  -- Mas la portada de cada video.
  rutas AS (
    SELECT e.id, e.creador_id, e.updated_at, e.vencida, e.archivo
      FROM enlaces e
     WHERE e.archivo IS NOT NULL
    UNION
    SELECT e.id, e.creador_id, e.updated_at, e.vencida, regexp_replace(e.archivo, '\.[^.]+$', '_thumb.jpg')
      FROM enlaces e
     WHERE e.archivo ~* '\.(mp4|webm|mov)$'
  ),
  -- Por que no se podria quitar lo de cada publicacion vencida. Cada tabla se lee una vez.
  retencion AS (
    SELECT p.id,
           array_remove(ARRAY[
             CASE WHEN p.id IN (SELECT s.product_id FROM public.sale_confirmations s)
                  THEN 'venta' END,
             CASE WHEN p.is_hidden IS TRUE
                    OR p.id IN (SELECT r.target_id FROM public.reports r WHERE r.target_type = 'listing')
                    OR p.creador_id IN (SELECT r.target_id FROM public.reports r
                                         WHERE r.target_type = 'user' AND r.status IN ('pending', 'reviewed'))
                    OR p.creador_id IN (SELECT f.id FROM public.profiles f WHERE f.is_hidden IS TRUE)
                  THEN 'reporte' END,
             CASE WHEN p.id IN (SELECT a.product_id FROM public.appointments a)
                    OR p.id IN (SELECT b.servicio_id FROM public.bookings b)
                  THEN 'cita' END,
             CASE WHEN p.id IN (SELECT w.product_id FROM public.reviews w)
                  THEN 'resena' END,
             CASE WHEN p.id IN (SELECT c.ultimo_producto_id FROM public.chats c WHERE c.ultimo_producto_id IS NOT NULL)
                    OR p.id IN (SELECT m.publicacion_id FROM public.messages m WHERE m.publicacion_id IS NOT NULL)
                  THEN 'chat' END,
             CASE WHEN p.id IN (SELECT q.linked_product_id FROM public.request_responses q WHERE q.linked_product_id IS NOT NULL)
                  THEN 'oferta' END
           ], NULL) AS motivos
      FROM publicaciones_todas p
     WHERE p.vencida
  ),
  -- Lo que hay en el almacen de las vencidas, una vez por archivo.
  en_almacen AS (
    SELECT o.name AS archivo,
           max(CASE WHEN (o.metadata->>'size') ~ '^[0-9]{1,18}$' THEN (o.metadata->>'size')::bigint END) AS bytes,
           (array_agg(r.creador_id ORDER BY r.updated_at DESC, r.id))[1] AS vendedor_id,
           array_agg(DISTINCT r.id) AS publicaciones,
           max(r.updated_at) AS eliminada_desde,
           -- Directo en la carpeta de quien vendia cada publicacion que lo nombra.
           bool_and(split_part(o.name, '/', 1) = r.creador_id::text
                    AND split_part(o.name, '/', 2) ~ '^[A-Za-z0-9_.-]+$'
                    AND split_part(o.name, '/', 2) !~ '^solicitudes-'
                    AND split_part(o.name, '/', 3) = '') AS en_su_carpeta
      FROM rutas r
      JOIN storage.objects o ON o.bucket_id = 'product-media' AND o.name = r.archivo
     WHERE r.vencida
     GROUP BY o.name
  ),
  -- Rutas que nombra algo que no es una publicacion.
  otras AS (
    SELECT substring(q.image_url FROM '/product-media/([^?#]+)') AS archivo
      FROM public.purchase_requests q
    UNION
    SELECT substring(f.foto FROM '/product-media/([^?#]+)')
      FROM public.profiles f
    UNION
    SELECT substring(u.url FROM '/product-media/([^?#]+)')
      FROM public.media_assets ma
     CROSS JOIN LATERAL unnest(ARRAY[ma.url_original, ma.url_optimized, ma.url_thumbnail]) AS u(url)
     WHERE NOT EXISTS (SELECT 1 FROM retencion v WHERE v.id = ma.owner_id)
  ),
  motivos AS (
    SELECT r.archivo, m.motivo
      FROM rutas r
      JOIN retencion v ON v.id = r.id
     CROSS JOIN LATERAL unnest(v.motivos) AS m(motivo)
    UNION
    SELECT r.archivo, 'otra_publicacion' FROM rutas r WHERE NOT r.vencida
    UNION
    SELECT x.archivo, 'otra_referencia' FROM otras x WHERE x.archivo IS NOT NULL
    UNION
    SELECT a.archivo, 'ruta_ajena' FROM en_almacen a WHERE a.en_su_carpeta IS NOT TRUE
  )
  SELECT a.archivo, a.bytes, a.vendedor_id, a.publicaciones, a.eliminada_desde,
         coalesce(array_agg(m.motivo ORDER BY m.motivo) FILTER (WHERE m.motivo IS NOT NULL), '{}'::text[])
    FROM en_almacen a
    LEFT JOIN motivos m ON m.archivo = a.archivo
   GROUP BY a.archivo, a.bytes, a.vendedor_id, a.publicaciones, a.eliminada_desde
   ORDER BY a.archivo;
END
$fn$;

COMMENT ON FUNCTION limpieza_privada.medios_de_publicaciones_eliminadas(interval) IS
  'Archivos de product-media a los que apunta una publicacion eliminada hace mas del plazo (30 dias o mas). retenido_por vacio = candidato a limpiarse. Solo lee.';

-- Lo unico que escribe: un renglon con el conteo. El plazo va fijo aqui.
CREATE OR REPLACE FUNCTION limpieza_privada.contar_medios_de_publicaciones_eliminadas()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $fn$
DECLARE
  c_plazo CONSTANT interval := interval '30 days';
  v_conteo limpieza_privada.conteos_de_medios;
BEGIN
  WITH lista AS MATERIALIZED (
    SELECT l.bytes, l.publicaciones, l.retenido_por
      FROM limpieza_privada.medios_de_publicaciones_eliminadas(c_plazo) l
  ),
  por_motivo AS (
    SELECT m.motivo, count(*) AS cuantos
      FROM lista l
     CROSS JOIN LATERAL unnest(l.retenido_por) AS m(motivo)
     GROUP BY m.motivo
  )
  INSERT INTO limpieza_privada.conteos_de_medios
         (plazo, publicaciones, archivos, bytes, candidatos, bytes_candidatos, retenidos)
  SELECT c_plazo,
         (SELECT count(DISTINCT p.id) FROM lista l CROSS JOIN LATERAL unnest(l.publicaciones) AS p(id)),
         count(*),
         coalesce(sum(l.bytes), 0),
         count(*) FILTER (WHERE l.retenido_por = '{}'),
         coalesce(sum(l.bytes) FILTER (WHERE l.retenido_por = '{}'), 0),
         coalesce((SELECT jsonb_object_agg(m.motivo, m.cuantos) FROM por_motivo m), '{}'::jsonb)
    FROM lista l
  RETURNING * INTO v_conteo;
  RETURN to_jsonb(v_conteo);
END
$fn$;

COMMENT ON FUNCTION limpieza_privada.contar_medios_de_publicaciones_eliminadas() IS
  'Cuenta los archivos de publicaciones eliminadas hace mas de 30 dias y anota el resultado en conteos_de_medios. No toca el almacen ni las publicaciones.';

REVOKE ALL ON FUNCTION limpieza_privada.medios_de_publicaciones_eliminadas(interval),
  limpieza_privada.contar_medios_de_publicaciones_eliminadas()
  FROM PUBLIC, anon, authenticated, service_role;

-- 10:53 UTC = 4:53 a.m. en Puebla, todo el ano.
DO $cron$
BEGIN
  IF to_regprocedure('cron.schedule(text,text,text)') IS NOT NULL THEN
    PERFORM cron.schedule('vicino-contar-medios-de-eliminadas', '53 10 * * *',
      'SELECT limpieza_privada.contar_medios_de_publicaciones_eliminadas()');
  END IF;
END
$cron$;

DO $verify$
DECLARE
  v_rol text;
  v_fn  text;
  c_funciones CONSTANT text[] := ARRAY[
    'limpieza_privada.medios_de_publicaciones_eliminadas(interval)',
    'limpieza_privada.contar_medios_de_publicaciones_eliminadas()'];
BEGIN
  FOREACH v_rol IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF has_schema_privilege(v_rol, 'limpieza_privada', 'USAGE')
       OR has_table_privilege(v_rol, 'limpieza_privada.conteos_de_medios', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE') THEN
      RAISE EXCEPTION '% alcanza limpieza_privada', v_rol;
    END IF;
    FOREACH v_fn IN ARRAY c_funciones LOOP
      IF has_function_privilege(v_rol, v_fn, 'EXECUTE') THEN
        RAISE EXCEPTION '% puede ejecutar %', v_rol, v_fn;
      END IF;
    END LOOP;
  END LOOP;

  -- Ninguna de las dos funciones quita ni cambia nada: la lista ni puede (STABLE) y la
  -- cuenta solo anota su renglon.
  IF (SELECT p.provolatile FROM pg_catalog.pg_proc p WHERE p.oid = c_funciones[1]::regprocedure) <> 's' THEN
    RAISE EXCEPTION 'la lista de medios dejo de ser STABLE';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
              WHERE p.oid IN (c_funciones[1]::regprocedure, c_funciones[2]::regprocedure)
                AND (p.prosecdef
                  OR p.proconfig IS NULL OR NOT ('search_path=""' = ANY (p.proconfig))
                  OR p.prosrc ~* '\m(delete|update|truncate|drop|alter|http_post|http_delete)\M')) THEN
    RAISE EXCEPTION 'las funciones de limpieza_privada no son las que se esperaban';
  END IF;

  -- En dos IF: sin pg_cron, la consulta de adentro ni se prepara.
  IF to_regclass('cron.job') IS NOT NULL THEN
    IF (SELECT count(*) FROM cron.job j
         WHERE j.jobname = 'vicino-contar-medios-de-eliminadas'
           AND j.schedule = '53 10 * * *'
           AND j.command = 'SELECT limpieza_privada.contar_medios_de_publicaciones_eliminadas()') <> 1 THEN
      RAISE EXCEPTION 'la tarea vicino-contar-medios-de-eliminadas no quedo programada una sola vez';
    END IF;
  END IF;
END
$verify$;
-- <<< cuerpo de 20261224000000

-- B. Linea base ------------------------------------------------------------------

CREATE TEMP TABLE ensayo_base ON COMMIT DROP AS
SELECT count(*)::integer AS archivos,
       count(*) FILTER (WHERE l.retenido_por = '{}')::integer AS candidatos,
       coalesce(sum(l.bytes) FILTER (WHERE l.retenido_por = '{}'), 0)::bigint AS bytes_candidatos,
       (SELECT count(DISTINCT p.id) FROM limpieza_privada.medios_de_publicaciones_eliminadas() x
         CROSS JOIN LATERAL unnest(x.publicaciones) AS p(id))::integer AS publicaciones,
       (SELECT count(*) FROM limpieza_privada.conteos_de_medios)::integer AS renglones
  FROM limpieza_privada.medios_de_publicaciones_eliminadas() l;

-- C. Datos inventados ------------------------------------------------------------

SET LOCAL session_replication_role = replica;

DO $datos$
DECLARE
  c_vende  CONSTANT uuid := '00e20000-0000-4000-8000-000000000001';
  c_compra CONSTANT uuid := '00e20000-0000-4000-8000-000000000002';
  c_otra   CONSTANT uuid := '00e20000-0000-4000-8000-000000000003';
  c_url    CONSTANT text := 'https://ensayo.invalid/storage/v1/object/public/product-media/';
  v record;
BEGIN
  FOR v IN
    SELECT * FROM (VALUES
      (11, 'eliminado', 40, ARRAY[c_vende || '/ensayo-a1.jpg', c_vende || '/ensayo-a2.mp4']),
      (12, 'eliminado', 40, ARRAY[c_vende || '/ensayo-b1.jpg']),
      (13, 'eliminado', 40, ARRAY[c_vende || '/ensayo-c1.jpg']),
      (14, 'eliminado', 40, ARRAY[c_vende || '/ensayo-d1.jpg']),
      (15, 'disponible', 40, ARRAY[c_vende || '/ensayo-d1.jpg']),
      (16, 'eliminado', 5, ARRAY[c_vende || '/ensayo-e1.jpg']),
      (17, 'eliminado', 40, ARRAY[c_otra || '/ensayo-f1.jpg'])
    ) AS t(n, estatus, dias, rutas)
  LOOP
    INSERT INTO public.products_services
           (id, creador_id, titulo, descripcion, categoria, precio, slug, estatus, updated_at,
            galeria_imagenes, imagen_principal)
    VALUES (('00e20000-0000-4000-8000-0000000000' || v.n)::uuid, c_vende,
            '[ENSAYO MEDIOS] publicacion ' || v.n, 'La deshace el ROLLBACK del ensayo.',
            'ensayo-medios', 1, 'ensayo-medios-00' || v.n, v.estatus::public.listing_status,
            now() - make_interval(days => v.dias),
            (SELECT array_agg(c_url || r ORDER BY i) FROM unnest(v.rutas) WITH ORDINALITY AS u(r, i)),
            c_url || v.rutas[1]);
  END LOOP;

  INSERT INTO storage.objects (bucket_id, name, owner_id, metadata)
  SELECT 'product-media', a.ruta, split_part(a.ruta, '/', 1), jsonb_build_object('size', a.bytes)
    FROM (VALUES
      (c_vende || '/ensayo-a1.jpg', 1000),
      (c_vende || '/ensayo-a2.mp4', 5000),
      (c_vende || '/ensayo-a2_thumb.jpg', 300),
      (c_vende || '/ensayo-b1.jpg', 1100),
      (c_vende || '/ensayo-c1.jpg', 1200),
      (c_vende || '/ensayo-d1.jpg', 1300),
      (c_vende || '/ensayo-e1.jpg', 1400),
      (c_otra || '/ensayo-f1.jpg', 1500)
    ) AS a(ruta, bytes);

  INSERT INTO public.sale_confirmations (product_id, buyer_id, seller_id, initiated_by, precio_acordado)
  VALUES ('00e20000-0000-4000-8000-000000000012', c_compra, c_vende, c_compra, 1);

  INSERT INTO public.reports (reporter_id, target_type, target_id, reason)
  VALUES (c_compra, 'listing', '00e20000-0000-4000-8000-000000000013', 'spam');
END
$datos$;

SET LOCAL session_replication_role = origin;

-- Como quedaron, para comprobar al final que nadie los toco.
CREATE TEMP TABLE ensayo_antes ON COMMIT DROP AS
SELECT 'publicacion' AS que, p.id::text AS cual, md5(p.estatus::text || '|' || p.updated_at::text || '|' || p.galeria_imagenes::text) AS huella
  FROM public.products_services p
 WHERE p.creador_id = '00e20000-0000-4000-8000-000000000001'
UNION ALL
SELECT 'archivo', o.name, md5(o.metadata::text)
  FROM storage.objects o
 WHERE o.bucket_id = 'product-media' AND o.name LIKE '00e20000-0000-4000-8000-00000000000_/ensayo-%';

-- D. Comprobaciones ----------------------------------------------------------------

DO $comprobar$
DECLARE
  c_vende CONSTANT uuid := '00e20000-0000-4000-8000-000000000001';
  c_otra  CONSTANT uuid := '00e20000-0000-4000-8000-000000000003';
  base    record;
  conteo  jsonb;
  v_mal   text;
BEGIN
  SELECT * INTO base FROM ensayo_base;
  IF (SELECT count(*) FROM ensayo_antes) <> 15 THEN
    RAISE EXCEPTION 'ENSAYO: se esperaban 7 publicaciones y 8 archivos inventados, hay % filas',
      (SELECT count(*) FROM ensayo_antes);
  END IF;

  -- 1. La lista, archivo por archivo.
  WITH esperado(ruta, bytes, retenido_por) AS (VALUES
    (c_vende || '/ensayo-a1.jpg', 1000::bigint, '{}'::text[]),
    (c_vende || '/ensayo-a2.mp4', 5000, '{}'),
    (c_vende || '/ensayo-a2_thumb.jpg', 300, '{}'),
    (c_vende || '/ensayo-b1.jpg', 1100, '{venta}'),
    (c_vende || '/ensayo-c1.jpg', 1200, '{reporte}'),
    (c_vende || '/ensayo-d1.jpg', 1300, '{otra_publicacion}'),
    (c_otra || '/ensayo-f1.jpg', 1500, '{ruta_ajena}')
  ),
  obtenido AS (
    SELECT l.ruta, l.bytes, l.retenido_por
      FROM limpieza_privada.medios_de_publicaciones_eliminadas() l
     WHERE l.vendedor_id = c_vende
  )
  SELECT string_agg(d.lado || ' ' || d.ruta || ' ' || d.bytes || ' ' || d.retenido_por::text, '; ' ORDER BY d.ruta, d.lado)
    INTO v_mal
    FROM (
      (SELECT 'falta' AS lado, e.* FROM esperado e EXCEPT SELECT 'falta', o.* FROM obtenido o)
      UNION ALL
      (SELECT 'sobra', o.* FROM obtenido o EXCEPT SELECT 'sobra', e.* FROM esperado e)
    ) d;
  IF v_mal IS NOT NULL THEN
    RAISE EXCEPTION 'ENSAYO: la lista no es la esperada: %', v_mal;
  END IF;

  -- 2. La cuenta sube justo lo de los datos inventados y deja su renglon.
  conteo := limpieza_privada.contar_medios_de_publicaciones_eliminadas();
  IF (conteo->>'archivos')::integer <> base.archivos + 7
     OR (conteo->>'candidatos')::integer <> base.candidatos + 3
     OR (conteo->>'bytes_candidatos')::bigint <> base.bytes_candidatos + 6300
     OR (conteo->>'publicaciones')::integer <> base.publicaciones + 5 THEN
    RAISE EXCEPTION 'ENSAYO: la cuenta no subio lo esperado (base %): %', to_jsonb(base), conteo;
  END IF;
  IF (SELECT count(*) FROM limpieza_privada.conteos_de_medios) <> base.renglones + 1
     OR NOT EXISTS (SELECT 1 FROM limpieza_privada.conteos_de_medios c
                     WHERE c.id = (conteo->>'id')::bigint
                       AND c.candidatos = base.candidatos + 3
                       AND c.plazo = interval '30 days'
                       AND (c.retenidos->>'venta')::integer >= 1
                       AND (c.retenidos->>'reporte')::integer >= 1
                       AND (c.retenidos->>'otra_publicacion')::integer >= 1
                       AND (c.retenidos->>'ruta_ajena')::integer >= 1) THEN
    RAISE EXCEPTION 'ENSAYO: la cuenta no dejo su renglon en conteos_de_medios: %', conteo;
  END IF;

  -- 3. Con menos de 30 dias no hay lista.
  BEGIN
    PERFORM count(*) FROM limpieza_privada.medios_de_publicaciones_eliminadas(interval '29 days');
    RAISE EXCEPTION 'ENSAYO: acepto un plazo de 29 dias';
  EXCEPTION WHEN invalid_parameter_value THEN
    NULL;
  END;

  -- 4. Nada se movio: ni un archivo ni una publicacion del ensayo.
  SELECT string_agg(d.que || ' ' || d.cual, ', ' ORDER BY d.cual) INTO v_mal
    FROM (
      SELECT a.que, a.cual, a.huella FROM ensayo_antes a
      EXCEPT
      (SELECT 'publicacion', p.id::text, md5(p.estatus::text || '|' || p.updated_at::text || '|' || p.galeria_imagenes::text)
         FROM public.products_services p WHERE p.creador_id = c_vende
       UNION ALL
       SELECT 'archivo', o.name, md5(o.metadata::text)
         FROM storage.objects o
        WHERE o.bucket_id = 'product-media' AND o.name LIKE '00e20000-0000-4000-8000-00000000000_/ensayo-%')
    ) d;
  IF v_mal IS NOT NULL THEN
    RAISE EXCEPTION 'ENSAYO: contar cambio o quito algo: %', v_mal;
  END IF;
END
$comprobar$;

SELECT 'PASS medios de publicaciones eliminadas: 3 candidatos (6300 bytes) y 4 retenidos (venta, reporte, '
       'otra_publicacion, ruta_ajena) entre los datos inventados; la de 5 dias no sale; la cuenta deja su '
       'renglon; ningun archivo ni publicacion cambio. Sin escritura persistente.' AS resultado,
       -- Lo que el staging ya tenia antes de los datos inventados: el numero que importa.
       (SELECT to_jsonb(b) FROM ensayo_base b) AS staging_sin_el_ensayo;

ROLLBACK;
