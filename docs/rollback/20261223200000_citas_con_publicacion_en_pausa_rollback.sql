-- Reversion de 20261223200000_citas_con_publicacion_en_pausa.sql
--
-- Quita publicaciones_de_mis_citas y borra la version del ledger. No toca citas ni
-- publicaciones. La app puede quedarse como esta: sin la funcion vuelve a decir «Esta
-- publicación ya no está visible».
--
-- Se corre a mano como postgres, entera: el BEGIN y el COMMIT la hacen una sola transaccion.
-- Se puede correr dos veces.

BEGIN;

SET LOCAL lock_timeout = '5s';

DROP FUNCTION IF EXISTS public.publicaciones_de_mis_citas(uuid[]);

DELETE FROM supabase_migrations.schema_migrations
 WHERE version = '20261223200000';

COMMIT;
