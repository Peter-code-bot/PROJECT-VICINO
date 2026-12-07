-- review-media y avatars: las filas de storage.objects las lee solo el dueno
-- de cada carpeta; las fotos se siguen viendo por su URL publica (6-dic-2026).
-- Es el mismo arreglo que 20261118230000 hace en product-media.
--
-- POR QUE. "Public read review media" (20260320000017) es FOR SELECT sin TO y
-- "avatar_read" (20260412000003) es FOR SELECT TO public: las dos valen tambien
-- para anon, y esa policy es la que decide quien puede listar el bucket. Con
-- la clave publica se listaba cada bucket entero, una carpeta por usuario con
-- su id.
--
-- POR QUE NO ROMPE LAS FOTOS. Los dos buckets son public = true, y Storage
-- sirve sus archivos por su URL publica sin mirar RLS: comprobado en staging
-- el 6-dic-2026, un bucket publico sin ninguna lectura para anon dio 200 por
-- /object/public. La app solo pide getPublicUrl en los dos. Por esta policy
-- pasan el listado y las escrituras que leen la fila: subir es un INSERT ...
-- RETURNING, el avatar sube con upsert (INSERT ... ON CONFLICT DO UPDATE) y el
-- formulario de resena retira con remove() lo que ya subio si falla una foto,
-- un DELETE ... RETURNING. Todas exigen que la fila se pueda leer, por eso el
-- dueno conserva el SELECT de SU carpeta. El avatar sube a <uid>/avatar-... y
-- las fotos de resena a <uid>/<venta>/...
--
-- NADIE MAS LO NECESITA. Ningun codigo llama a list(), download() ni
-- createSignedUrl() sobre estos buckets, y la Edge Function delete-account
-- trabaja con la clave de servicio, que salta RLS: esta policy no cambia lo
-- que borra.
--
-- Reversion: docs/rollback/20261206234923_review_media_y_avatars_sin_listado_rollback.sql

SET LOCAL lock_timeout = '5s';

DROP POLICY IF EXISTS "Public read review media" ON storage.objects;
DROP POLICY IF EXISTS "Owner read review media" ON storage.objects;

CREATE POLICY "Owner read review media"
  ON storage.objects FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'review-media'
    AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
  );

-- Mismo nombre que las otras tres de avatars (avatar_upload, avatar_update y
-- avatar_delete), que ya eran solo de la carpeta propia.
DROP POLICY IF EXISTS "avatar_read" ON storage.objects;

CREATE POLICY "avatar_read"
  ON storage.objects FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'avatars'
    AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
  );

DO $verify$
DECLARE
  abiertas text;
  visibles_para_anon bigint;
BEGIN
  -- Ninguna lectura permisiva para anon o public que alcance estos buckets:
  -- ni las que los nombran ni las que no filtran por bucket.
  SELECT string_agg(policyname, ', ' ORDER BY policyname)
    INTO abiertas
    FROM pg_policies
   WHERE schemaname = 'storage' AND tablename = 'objects'
     AND cmd IN ('SELECT', 'ALL') AND permissive = 'PERMISSIVE'
     AND roles && ARRAY['anon', 'public']::name[]
     AND (coalesce(qual, '') ~ '''(review-media|avatars)''' OR coalesce(qual, '') !~ 'bucket_id');
  IF abiertas IS NOT NULL THEN
    RAISE EXCEPTION 'sin sesion se sigue leyendo review-media o avatars: %', abiertas;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies
                  WHERE schemaname = 'storage' AND tablename = 'objects'
                    AND policyname = 'Owner read review media'
                    AND cmd = 'SELECT' AND roles = '{authenticated}'::name[]) THEN
    RAISE EXCEPTION 'falta la lectura del dueno de review-media';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies
                  WHERE schemaname = 'storage' AND tablename = 'objects'
                    AND policyname = 'avatar_read'
                    AND cmd = 'SELECT' AND roles = '{authenticated}'::name[]) THEN
    RAISE EXCEPTION 'falta la lectura del dueno de avatars';
  END IF;

  -- Lo que de verdad importa: anon ya no ve ni una fila de los dos buckets.
  SET LOCAL ROLE anon;
  SELECT count(*) INTO visibles_para_anon
    FROM storage.objects WHERE bucket_id IN ('review-media', 'avatars');
  RESET ROLE;
  IF visibles_para_anon <> 0 THEN
    RAISE EXCEPTION 'anon todavia ve % objetos de review-media o avatars', visibles_para_anon;
  END IF;
END
$verify$;

-- VERIFY (a mano, solo lectura):
--   SELECT policyname, cmd, roles FROM pg_policies
--    WHERE schemaname = 'storage' AND tablename = 'objects'
--      AND (policyname ILIKE '%review media%' OR policyname ILIKE 'avatar_%');
--   -- ya no sale "Public read review media"; "Owner read review media" y
--   -- "avatar_read" salen como SELECT {authenticated}
