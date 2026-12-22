-- Reversion de 20261221214500_dispositivos_push.sql
--
-- ANTES: vuelve a desplegar el send-push anterior. El nuevo lee esta tabla, y
-- sin ella no manda ningun aviso.
--
-- Quita la tabla, su trigger y su funcion, y la version del ledger para poder
-- aplicarla de nuevo. profiles.fcm_token se queda como este: guarda el ultimo
-- telefono que registro cada cuenta, que es el que lee el send-push anterior.
--
-- Se corre a mano como postgres, entera: el BEGIN y el COMMIT la hacen una sola
-- transaccion. Se puede correr dos veces.

BEGIN;

SET LOCAL lock_timeout = '5s';

DROP TRIGGER IF EXISTS sincronizar_dispositivo_push ON public.profiles;
DROP FUNCTION IF EXISTS public.sincronizar_dispositivo_push();
DROP TABLE IF EXISTS public.dispositivos_push;

DO $ledger$
BEGIN
  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    EXECUTE $q$DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261221214500'$q$;
  END IF;
END
$ledger$;

COMMIT;
