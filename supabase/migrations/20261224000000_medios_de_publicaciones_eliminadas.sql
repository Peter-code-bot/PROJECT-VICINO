-- Fotos y videos de publicaciones eliminadas: contar lo que se podria limpiar.
--
-- ESTA MIGRACION NO QUITA NINGUN ARCHIVO NI NINGUNA FILA. Solo lista y cuenta.
--
-- Eliminar una publicacion cambia su estado y la fila se queda (deleteProduct escribe
-- estatus = 'eliminado'). Sus fotos y videos se quedan en el bucket product-media: la
-- limpieza del almacen solo corre al editar (cleanupRemovedMedia) y al dar de baja la cuenta.
--
-- Que deja:
--   * limpieza_privada.medios_de_publicaciones_eliminadas(plazo): un renglon por archivo que
--     SI esta en product-media y al que apunta una publicacion eliminada hace mas del plazo.
--     retenido_por dice por que no se podria quitar; vacio = candidato.
--   * limpieza_privada.contar_medios_de_publicaciones_eliminadas(): hace esa lista con 30 dias
--     y anota el conteo en limpieza_privada.conteos_de_medios. Es lo unico que escribe.
--   * La tarea vicino-contar-medios-de-eliminadas, una vez al dia, que llama a esa cuenta.
--
-- De donde sale cada cosa:
--   * La ruta: lo que sigue a /product-media/ en la URL guardada en galeria_imagenes e
--     imagen_principal, sin mirar el dominio ni lo que va despues de ? o #. Cada video trae
--     ademas su portada, <ruta>_thumb.jpg, como en apps/web/lib/media/cleanup.ts.
--   * El plazo: updated_at. La tabla no guarda cuando se elimino; eliminar siempre mueve
--     updated_at y los contadores no (20261214130000), asi que nunca es anterior a la
--     eliminacion. Cualquier otro cambio posterior lo reinicia: se espera de mas, nunca de menos.
--
-- Motivos de retencion (valor por defecto: todos retienen; cuales valen lo decide el dueno):
--   venta             la publicacion tiene una venta, en cualquier estado
--   reporte           tiene un reporte en cualquier estado, la oculto moderacion, o quien
--                     vende tiene un reporte abierto o la cuenta oculta por moderacion
--   cita              tiene una cita o una reservacion
--   resena            tiene una resena
--   chat              un chat o un mensaje la nombra
--   oferta            una oferta a una solicitud la enlaza
--   otra_publicacion  el mismo archivo esta en una publicacion que no ha vencido: viva, o
--                     eliminada hace menos del plazo
--   otra_referencia   lo usa una solicitud, una fila de media_assets de otro dueno o la foto
--                     de un perfil
--   ruta_ajena        no esta directo en la carpeta de quien vendia (temp/ antiguo, la carpeta
--                     de otra cuenta, processed/ del proceso de video, solicitudes-*)
-- Los favoritos y las metricas no retienen.
--
-- Permisos: esquema privado, sin USAGE para anon, authenticated ni service_role. Lo corre el
-- dueno (la tarea programada y el editor de SQL). Las dos funciones son SECURITY INVOKER y se
-- niegan con un rol sujeto a RLS: con las referencias a medias, la lista saldria de mas.
--
-- Orden con la app: ninguno, la app no usa nada de esto.
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261224000000_medios_de_publicaciones_eliminadas_rollback.sql
-- Prueba: scripts/test-medios-de-publicaciones-eliminadas-sql.ts
-- Ensayo en staging: scripts/staging/ensayar-medios-de-publicaciones-eliminadas.sql
--
-- Leer el ultimo conteo:
--   SELECT * FROM limpieza_privada.conteos_de_medios ORDER BY id DESC LIMIT 1;
-- Ver los candidatos:
--   SELECT * FROM limpieza_privada.medios_de_publicaciones_eliminadas() WHERE retenido_por = '{}';
-- Apagar la tarea:
--   SELECT cron.unschedule('vicino-contar-medios-de-eliminadas');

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
