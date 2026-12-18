-- Pago al recibir, cron del trabajador y latido (T-07 de
-- openspec/changes/2026-12-06-pago-al-recibir/tasks.md).
--
--   pagos_llamar_trabajador  POST a la Edge Function pagos-trabajador. La URL y
--                            el secreto salen de Vault (pagos_trabajador_url,
--                            pagos_trabajador_secret): este archivo no lleva
--                            URL ni secreto escritos. Si falta alguno devuelve
--                            NULL con un NOTICE y no llama. timeout de 30 s
--                            por el arranque en frio (20260826061500).
--   pagos_revisar_latido     abre la alerta trabajador_sin_latido (sin
--                            duplicados) si el ultimo latido tiene mas de 5
--                            minutos y hay al menos un vendedor habilitado en
--                            el piloto. Sin piloto, el trabajador puede estar
--                            apagado sin que importe.
--   jobs                     pagos-trabajador-1m (* * * * *) y
--                            pagos-revisar-latido-5m (*/5 * * * *), con el
--                            patron de 20260826061500: cron.unschedule en un
--                            DO antes de cron.schedule, asi es idempotente.
--
-- Antes de aplicar, crear en Vault (SQL editor, nunca en el repo):
--   SELECT vault.create_secret('<url de pagos-trabajador>', 'pagos_trabajador_url');
--   SELECT vault.create_secret('<secreto del trabajador>', 'pagos_trabajador_secret');
-- Sin ellos los jobs corren y no llaman: el NOTICE queda en cron.job_run_details.
--
-- Sin BEGIN/COMMIT: scripts/apply-migration.mjs envuelve el archivo.
-- Reversion: docs/rollback/20261217090600_pagos_cron_rollback.sql

SET LOCAL lock_timeout = '5s';

CREATE FUNCTION public.pagos_llamar_trabajador()
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_url     text;
  v_secreto text;
BEGIN
  SELECT s.decrypted_secret INTO v_url
    FROM vault.decrypted_secrets s WHERE s.name = 'pagos_trabajador_url';
  SELECT s.decrypted_secret INTO v_secreto
    FROM vault.decrypted_secrets s WHERE s.name = 'pagos_trabajador_secret';
  IF coalesce(btrim(v_url), '') = '' OR coalesce(btrim(v_secreto), '') = '' THEN
    RAISE NOTICE 'pagos_llamar_trabajador: faltan pagos_trabajador_url o pagos_trabajador_secret en Vault';
    RETURN NULL;
  END IF;
  RETURN net.http_post(
    url := v_url,
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_secreto),
    body := '{}'::jsonb,
    timeout_milliseconds := 30000
  );
END
$$;

CREATE FUNCTION public.pagos_revisar_latido()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ultimo timestamptz;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.pagos_cuentas_vendedor cv WHERE cv.habilitado_piloto) THEN
    RETURN;
  END IF;
  SELECT l.ultimo_at INTO v_ultimo FROM public.pagos_latido l WHERE l.id;
  IF v_ultimo IS NULL OR v_ultimo < now() - interval '5 minutes' THEN
    PERFORM public.pagos_alertar('trabajador_sin_latido', NULL, NULL,
      jsonb_build_object('ultimo_at', v_ultimo));
  END IF;
END
$$;

-- Internas: solo el dueno (el job de cron corre como postgres).
REVOKE ALL ON FUNCTION public.pagos_llamar_trabajador() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pagos_revisar_latido() FROM PUBLIC, anon, authenticated, service_role;

DO $$
DECLARE
  nombre text;
BEGIN
  FOREACH nombre IN ARRAY ARRAY['pagos-trabajador-1m', 'pagos-revisar-latido-5m'] LOOP
    BEGIN
      PERFORM cron.unschedule(nombre);
    EXCEPTION WHEN OTHERS THEN
      -- "could not find valid entry for job" si aun no existe.
      NULL;
    END;
  END LOOP;
END $$;

SELECT cron.schedule(
  'pagos-trabajador-1m',
  '* * * * *',
  $job$ SELECT public.pagos_llamar_trabajador() $job$
);

SELECT cron.schedule(
  'pagos-revisar-latido-5m',
  '*/5 * * * *',
  $job$ SELECT public.pagos_revisar_latido() $job$
);

DO $verify$
DECLARE
  f   text;
  rol text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.pagos_llamar_trabajador()', 'public.pagos_revisar_latido()'] LOOP
    FOREACH rol IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
      IF has_function_privilege(rol, f, 'EXECUTE') THEN
        RAISE EXCEPTION 'pagos: % puede ejecutar %', rol, f;
      END IF;
    END LOOP;
    IF (SELECT NOT p.prosecdef OR p.proconfig IS NULL OR NOT ('search_path=""' = ANY (p.proconfig))
          FROM pg_catalog.pg_proc p WHERE p.oid = f::regprocedure) THEN
      RAISE EXCEPTION 'pagos: % sin SECURITY DEFINER o sin search_path vacio', f;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM cron.job
       WHERE (jobname, schedule) IN (('pagos-trabajador-1m', '* * * * *'),
                                     ('pagos-revisar-latido-5m', '*/5 * * * *'))) <> 2 THEN
    RAISE EXCEPTION 'pagos: faltan los jobs de cron';
  END IF;
END
$verify$;
