-- Reversion de 20261224000000_medios_de_publicaciones_eliminadas.sql
--
-- Apaga la tarea, quita las dos funciones, el registro de conteos y el esquema, y borra la
-- version del ledger. Los conteos anotados se pierden: son solo numeros. No toca
-- publicaciones ni archivos, igual que la migracion.
--
-- Se corre a mano como postgres, entera: el BEGIN y el COMMIT la hacen una sola transaccion.
-- Se puede correr dos veces.

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $cron$
BEGIN
  IF to_regprocedure('cron.unschedule(text)') IS NOT NULL AND to_regclass('cron.job') IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'vicino-contar-medios-de-eliminadas') THEN
      PERFORM cron.unschedule('vicino-contar-medios-de-eliminadas');
    END IF;
  END IF;
END
$cron$;

DROP FUNCTION IF EXISTS limpieza_privada.contar_medios_de_publicaciones_eliminadas();
DROP FUNCTION IF EXISTS limpieza_privada.medios_de_publicaciones_eliminadas(interval);
DROP TABLE IF EXISTS limpieza_privada.conteos_de_medios;
-- Sin CASCADE: si alguien puso algo mas en el esquema, esto falla y no se pierde.
DROP SCHEMA IF EXISTS limpieza_privada;

DELETE FROM supabase_migrations.schema_migrations
 WHERE version = '20261224000000';

COMMIT;
