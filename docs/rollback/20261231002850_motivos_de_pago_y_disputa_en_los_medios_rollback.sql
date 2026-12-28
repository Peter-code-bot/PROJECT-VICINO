-- Reversión de 20261231002850_motivos_de_pago_y_disputa_en_los_medios.sql.
--
-- La lista deja de decir 'pago' y 'disputa'. Los conteos ya anotados se quedan. No hay que publicar nada antes ni después.
--
-- Se corre a mano como postgres, entera: el BEGIN y el COMMIT la hacen una sola transacción. Se puede correr dos veces.

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $antes$
DECLARE
  v_md5 text := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
                  WHERE p.oid = to_regprocedure('limpieza_privada.medios_de_publicaciones_eliminadas(interval)'));
BEGIN
  IF v_md5 IS NULL OR v_md5 NOT IN ('3766b9c20780fdab526aedf270311516', '60ed17a4fa16ee6f9c293e1f18fb33d5') THEN
    RAISE EXCEPTION 'medios_de_publicaciones_eliminadas: el cuerpo vivo no es el revisado (md5 %). No se revierte nada.', coalesce(v_md5, 'no esta');
  END IF;
END
$antes$;

-- La función de 20261224000000, tal cual.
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

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231002850';

COMMIT;
