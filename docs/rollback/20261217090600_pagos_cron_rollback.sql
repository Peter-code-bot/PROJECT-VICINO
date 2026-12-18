-- Reversion de 20261217090600_pagos_cron. Se corre a mano, como postgres.
--
-- Quita los jobs pagos-trabajador-1m y pagos-revisar-latido-5m y sus dos
-- funciones. No toca datos ni los secretos de Vault (pagos_trabajador_url,
-- pagos_trabajador_secret): borrarlos, si hace falta, va aparte.
--
-- Sin BEGIN/COMMIT a proposito: scripts/test-pago-al-recibir-sql.ts la corre
-- dentro de su propia transaccion. En psql, envolverla en BEGIN; ... COMMIT;.

SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  nombre text;
BEGIN
  FOREACH nombre IN ARRAY ARRAY['pagos-trabajador-1m', 'pagos-revisar-latido-5m'] LOOP
    BEGIN
      PERFORM cron.unschedule(nombre);
    EXCEPTION WHEN OTHERS THEN
      -- "could not find valid entry for job" si ya no existe.
      NULL;
    END;
  END LOOP;
END $$;

DROP FUNCTION IF EXISTS public.pagos_revisar_latido();
DROP FUNCTION IF EXISTS public.pagos_llamar_trabajador();
