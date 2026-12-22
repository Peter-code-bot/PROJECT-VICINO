-- Las fotos de comunidades siguen a lo que las lleva.
--
-- Que queda, en el bucket community-media:
--   1. Leer una foto pide poder ver la publicacion, el comentario o el evento que la lleva: la
--      misma regla con la que se ve ese contenido en la app.
--   2. Los archivos los quita el servidor. Una sesion los sube, como hasta ahora.
--   3. Dos indices, para encontrar por su foto la publicacion o el evento.
--
-- Orden con la app: ninguno. Lo que hoy pinta la app sale de lecturas que ya piden lo mismo, y
-- los paneles y la pagina publica de un evento firman con el servidor. Ninguna fila ni archivo
-- cambia al aplicar esto.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261223230000_fotos_de_comunidades_rollback.sql
-- Prueba: scripts/test-comunidades-fotos-sql.ts

SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 0. Las dos reglas que cambian son las conocidas
-- ---------------------------------------------------------------------------
DO $preflight$
DECLARE
  v record;
  v_viva text;
BEGIN
  -- md5 de cada regla: la de 20260916140000 y la de este archivo.
  FOR v IN
    SELECT * FROM (VALUES
      ('community media: leer lo de mis comunidades',
       'fda853300a3506e40bb684de9bff87a7', 'a67979c73f75d5d7d3c653124ca1f76f'),
      ('community media: borrar lo mio',
       '77aa5c2b3baaee6356a415dda2bd11e2', '68934a3e9455fa72420237eb05902327')
    ) AS t (regla, vigente, nueva)
  LOOP
    SELECT md5(pg_get_expr(p.polqual, p.polrelid)) INTO v_viva
      FROM pg_policy p
     WHERE p.polrelid = 'storage.objects'::regclass AND p.polname = v.regla;
    IF v_viva IS DISTINCT FROM v.vigente AND v_viva IS DISTINCT FROM v.nueva THEN
      RAISE EXCEPTION 'la regla "%" no es la conocida (%): parte de la viva y rehaz esta migracion',
        v.regla, coalesce(v_viva, 'no existe');
    END IF;
  END LOOP;
END
$preflight$;

-- ---------------------------------------------------------------------------
-- 1. Que publicacion o evento lleva una foto
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_community_posts_imagenes
  ON public.community_posts USING gin (imagenes);
CREATE INDEX IF NOT EXISTS idx_community_events_foto
  ON public.community_events (foto_path) WHERE foto_path IS NOT NULL;

-- SECURITY DEFINER: encuentra la fila por su foto y pregunta por ella con las mismas funciones
-- que usan las lecturas de la app. Un comentario se ve dentro de su publicacion.
CREATE OR REPLACE FUNCTION vicino_guard.foto_de_comunidad_a_la_vista(p_ruta text)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM public.community_posts p
     WHERE p.imagenes @> ARRAY[p_ruta]
       AND public.puedo_ver_publicacion(p.id)
       AND (p.parent_post_id IS NULL OR public.puedo_ver_publicacion(p.parent_post_id))
  ) OR EXISTS (
    SELECT 1
      FROM public.community_events e
     WHERE e.foto_path = p_ruta
       AND e.oculto_por_moderacion = false
       AND public.comunidad_ve_eventos(e.community_id)
  );
$function$;

REVOKE ALL ON FUNCTION vicino_guard.foto_de_comunidad_a_la_vista(text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION vicino_guard.foto_de_comunidad_a_la_vista(text) TO authenticated;

COMMENT ON FUNCTION vicino_guard.foto_de_comunidad_a_la_vista(text) IS
  'true si quien consulta puede ver la publicacion, el comentario o el evento que lleva esa foto de community-media (puedo_ver_publicacion, comunidad_ve_eventos). La llama la regla de lectura del bucket.';

-- ---------------------------------------------------------------------------
-- 2. Las dos reglas, al final: es lo que toma storage.objects
-- ---------------------------------------------------------------------------
ALTER POLICY "community media: leer lo de mis comunidades" ON storage.objects
  USING (
    bucket_id = 'community-media'
    and vicino_guard.foto_de_comunidad_a_la_vista(name)
  );

-- Ninguna sesion: los archivos los quita el servidor.
ALTER POLICY "community media: borrar lo mio" ON storage.objects
  USING (false);
