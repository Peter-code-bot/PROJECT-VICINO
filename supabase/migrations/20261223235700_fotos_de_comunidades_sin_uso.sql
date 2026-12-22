-- fotos_de_comunidad_sin_uso: los archivos de community-media que ya nadie usa.
--
-- La llama la limpieza diaria (apps/web/app/api/cron/limpiar-fotos-comunidad), que quita del
-- almacen lo que devuelve. Aqui solo se lee.
--
-- Que devuelve: rutas que ninguna publicacion, comentario ni evento lleva, este a la vista u
-- oculto. De la mas antigua a la mas nueva, hasta 1000 por llamada. Con cada una van cuantas
-- sobran, quepan o no en la lista, y cuantos archivos hay en el bucket: si sobra una parte
-- grande, la tarea no quita nada.
--
-- Que deja fuera, aunque nadie lo lleve:
--   * Lo que se subio hace menos de 7 dias: una foto sube antes de publicarse, y una pagina que
--     se quedo abierta puede volver a mandar la misma.
--   * Lo reportado por seguridad infantil, mientras tenga su renglon en critical_reports, sea cual
--     sea el estado del reporte, o el reporte siga sin desestimar: todo lo de esa comunidad, o lo
--     de esa persona si se reporto la cuenta. Si lo reportado ya no existe, lo que se subio antes
--     del reporte.
--
-- Si otra tabla guarda algun dia rutas de este bucket, tiene que sumarse aqui: lo recuerda la
-- prueba de la ruta, que falla cuando aparece otro sitio que sube.
--
-- SECURITY INVOKER: la service role ya lee estas tablas y storage.objects. Solo ella la ejecuta.
--
-- Orden con la app: esta migracion y despues la web. Crea la funcion y dos indices (los mismos de
-- 20261223230000, si no estan); ninguna fila ni archivo cambia al aplicarla.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261223235700_fotos_de_comunidades_sin_uso_rollback.sql
-- Prueba: scripts/test-comunidades-fotos-sin-uso-sql.ts

SET LOCAL lock_timeout = '5s';

CREATE INDEX IF NOT EXISTS idx_community_posts_imagenes
  ON public.community_posts USING gin (imagenes);
CREATE INDEX IF NOT EXISTS idx_community_events_foto
  ON public.community_events (foto_path) WHERE foto_path IS NOT NULL;

CREATE OR REPLACE FUNCTION public.fotos_de_comunidad_sin_uso(p_limite integer DEFAULT 500)
RETURNS TABLE (ruta text, sobran bigint, total bigint)
LANGUAGE sql
STABLE SECURITY INVOKER
SET search_path = ''
AS $function$
  SELECT o.name,
         count(*) OVER (),
         (SELECT count(*) FROM storage.objects t WHERE t.bucket_id = 'community-media')
    FROM storage.objects o
   WHERE o.bucket_id = 'community-media'
     AND o.created_at < now() - interval '7 days'
     AND NOT EXISTS (SELECT 1 FROM public.community_posts p WHERE p.imagenes @> ARRAY[o.name])
     AND NOT EXISTS (SELECT 1 FROM public.community_events e WHERE e.foto_path = o.name)
     -- La ruta es {comunidad}/{persona}/{archivo}.
     AND NOT EXISTS (
       SELECT 1
         FROM public.reports r
        WHERE (EXISTS (SELECT 1 FROM public.critical_reports c WHERE c.report_id = r.id)
               OR (r.reason = 'child_safety'::public.report_reason
                   AND r.status <> 'dismissed'::public.report_status))
          AND CASE r.target_type
                WHEN 'user'::public.report_target_type THEN
                  r.target_id::text = split_part(o.name, '/', 2)
                WHEN 'community_post'::public.report_target_type THEN coalesce(
                  (SELECT p.community_id::text = split_part(o.name, '/', 1)
                     FROM public.community_posts p WHERE p.id = r.target_id),
                  o.created_at <= r.created_at)
                WHEN 'community_event'::public.report_target_type THEN coalesce(
                  (SELECT e.community_id::text = split_part(o.name, '/', 1)
                     FROM public.community_events e WHERE e.id = r.target_id),
                  o.created_at <= r.created_at)
                ELSE false
              END
     )
   ORDER BY o.created_at, o.name
   LIMIT least(greatest(coalesce(p_limite, 500), 1), 1000);
$function$;

REVOKE ALL ON FUNCTION public.fotos_de_comunidad_sin_uso(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fotos_de_comunidad_sin_uso(integer) TO service_role;

COMMENT ON FUNCTION public.fotos_de_comunidad_sin_uso(integer) IS
  'Rutas de community-media que ninguna publicacion, comentario ni evento lleva, subidas hace mas de 7 dias, de la mas antigua a la mas nueva (500 por omision, 1000 como mucho). Con cada una, cuantas sobran en total y cuantos archivos hay. Deja fuera lo que pueda ser de algo con renglon en critical_reports, sea cual sea el estado del reporte. La usa la limpieza diaria de la web. Solo service_role; SECURITY INVOKER.';

NOTIFY pgrst, 'reload schema';
