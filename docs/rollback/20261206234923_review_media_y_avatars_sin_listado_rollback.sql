-- Reversion de 20261206234923_review_media_y_avatars_sin_listado. Se corre a mano.
-- Devuelve las dos lecturas publicas tal como las crearon 20260320000017
-- ("Public read review media", FOR SELECT sin TO) y 20260412000003
-- ("avatar_read", FOR SELECT TO public), y con ellas el listado de los dos
-- buckets con la clave anon. Las URL publicas de las fotos funcionan igual con
-- y sin esto.
-- La fila de 20261206234923 se queda en el ledger y apply-migration.mjs no
-- reaplica una version que ya esta: volver a cerrar pide una migracion nueva.

begin;

DROP POLICY IF EXISTS "Owner read review media" ON storage.objects;
DROP POLICY IF EXISTS "Public read review media" ON storage.objects;

CREATE POLICY "Public read review media"
  ON storage.objects FOR SELECT
  USING (bucket_id = 'review-media');

DROP POLICY IF EXISTS "avatar_read" ON storage.objects;

CREATE POLICY "avatar_read"
  ON storage.objects FOR SELECT
  TO public
  USING (bucket_id = 'avatars');

commit;
