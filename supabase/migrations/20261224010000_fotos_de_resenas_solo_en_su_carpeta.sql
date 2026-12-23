-- review-media: el repo, con las mismas reglas de subir y borrar que producción.
--
-- Producción tiene desde antes "Owner upload review media" y "Owner delete review media": cada quien sube y
-- borra solo dentro de su carpeta (<uid>/<venta>/...). El repo se quedó con la regla de 20260320000017, que solo
-- pide sesión para subir, y con ninguna para borrar. Una base hecha desde el repo, como staging, no retira las
-- fotos de una reseña que no se publicó: remove() contesta bien y no borra nada.
--
-- En producción no cambia ningún permiso: las dos políticas se vuelven a crear iguales (leídas el 22-dic-2026,
-- solo lectura). La lectura (20261206234923) no se toca, y las fotos se siguen viendo por su URL pública.
--
-- Se puede repetir. Sin BEGIN/COMMIT: la transacción la pone quien la aplica.
-- Reversión: docs/rollback/20261224010000_fotos_de_resenas_solo_en_su_carpeta_rollback.sql.

SET LOCAL lock_timeout = '5s';

DROP POLICY IF EXISTS "Authenticated upload review media" ON storage.objects;
DROP POLICY IF EXISTS "Owner upload review media" ON storage.objects;
DROP POLICY IF EXISTS "Owner delete review media" ON storage.objects;

CREATE POLICY "Owner upload review media"
  ON storage.objects FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'review-media'
    AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
  );

CREATE POLICY "Owner delete review media"
  ON storage.objects FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'review-media'
    AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
  );

DO $verify$
DECLARE
  sobran text;
BEGIN
  -- Ninguna otra política deja subir a review-media ni borrar de ahí: ni las que lo nombran ni las que no
  -- miran el bucket. Una condición que es solo "false" no deja pasar nada (así está la de borrar en Comunidades).
  SELECT string_agg(p.policyname, ', ' ORDER BY p.policyname) INTO sobran
    FROM pg_policies p
   WHERE p.schemaname = 'storage' AND p.tablename = 'objects' AND p.permissive = 'PERMISSIVE'
     AND p.cmd IN ('INSERT', 'DELETE', 'ALL')
     AND p.policyname NOT IN ('Owner upload review media', 'Owner delete review media')
     AND p.roles && ARRAY['anon', 'authenticated', 'public']::name[]
     AND EXISTS (SELECT 1 FROM (VALUES (p.qual), (p.with_check)) c (condicion)
                  WHERE c.condicion <> 'false'
                    AND (c.condicion ~ '''review-media''' OR c.condicion !~ 'bucket_id'));
  IF sobran IS NOT NULL THEN
    RAISE EXCEPTION 'otra política alcanza review-media: %', sobran;
  END IF;
END
$verify$;
