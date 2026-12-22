-- Reversion de 20261223235930_bitacora_de_verificaciones.sql
--
-- Quita el disparador y su funcion, y la version del ledger para poder aplicarla de nuevo. No toca
-- ninguna verificacion ni ninguna fila de la bitacora: lo ya anotado se queda.
--
-- Se corre a mano como postgres, entera: el BEGIN y el COMMIT la hacen una sola transaccion. Se
-- puede correr dos veces.

BEGIN;

SET LOCAL lock_timeout = '5s';

DROP TRIGGER IF EXISTS trg_seller_verification_anota_cambio ON public.seller_verification;
DROP FUNCTION IF EXISTS vicino_guard.cambio_de_verificacion_se_anota();

DELETE FROM supabase_migrations.schema_migrations
 WHERE version = '20261223235930';

COMMIT;
