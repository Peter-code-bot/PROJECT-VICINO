-- Reversion de 20261223230000_fotos_de_comunidades.
--
-- Devuelve las dos reglas de community-media de 20260916140000 y quita la funcion y los dos
-- indices. No toca archivos ni filas. Se puede repetir.

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER POLICY "community media: leer lo de mis comunidades" ON storage.objects
  USING (
    bucket_id = 'community-media'
    and public.puedo_ver_media_de_comunidad(name)
  );

ALTER POLICY "community media: borrar lo mio" ON storage.objects
  USING (
    bucket_id = 'community-media'
    and (storage.foldername(name))[2] = ((select auth.uid()))::text
  );

DROP FUNCTION IF EXISTS vicino_guard.foto_de_comunidad_a_la_vista(text);
DROP INDEX IF EXISTS public.idx_community_events_foto;
DROP INDEX IF EXISTS public.idx_community_posts_imagenes;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261223230000';

COMMIT;
