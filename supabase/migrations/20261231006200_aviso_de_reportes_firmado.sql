-- El aviso por correo de cada reporte va firmado.
--
-- notify_report_created manda, ademas del secreto de siempre, la hora y la firma HMAC-SHA256 de «hora.cuerpo» con ese mismo
-- secreto (el webhook_secret de Vault), como firma Meta sus webhooks. /api/admin/report-webhook acepta cualquiera de las dos:
-- la firma, con cinco minutos de margen, o el secreto. Lo demas del cuerpo es el de 20261222160000.
--
-- Orden con la web: da igual. La de antes no mira las cabeceras nuevas y sigue con el secreto; la de ahora acepta a la base de
-- antes. Si no se puede firmar, el aviso sale igual.
-- Cuando la web nueva ya este publicada y los avisos lleguen con su firma buena, el secreto se puede dejar de mandar, en otra
-- migracion.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede aplicar dos veces.
-- Reversion: docs/rollback/20261231006200_aviso_de_reportes_firmado_rollback.sql
-- Prueba: scripts/test-aviso-de-reportes-firmado.ts

SET LOCAL lock_timeout = '5s';

-- Solo sobre la funcion revisada, y con pgcrypto donde se le llama. md5 del cuerpo sin retornos de carro: el vigente y el de
-- este archivo.
DO $guarda$
DECLARE
  v_cuerpo text;
BEGIN
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_cuerpo
    FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure('public.notify_report_created()');
  IF v_cuerpo IS DISTINCT FROM 'eaaaff163864940a915ca9337337eb9b' AND v_cuerpo IS DISTINCT FROM 'f4666806cef40316fa175b3bc95f18c7' THEN
    RAISE EXCEPTION 'notify_report_created no es la conocida (%): parte de su cuerpo vivo y rehaz esta migracion', coalesce(v_cuerpo, 'no existe');
  END IF;
  IF to_regprocedure('extensions.hmac(bytea,bytea,text)') IS NULL THEN
    RAISE EXCEPTION 'falta pgcrypto en el esquema extensions: sin el no se puede firmar';
  END IF;
END
$guarda$;

CREATE OR REPLACE FUNCTION public.notify_report_created()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_secret  text;
  v_cuerpo  jsonb;
  v_hora    text;
  v_firma   jsonb := '{}'::jsonb;
BEGIN
  -- Los demas motivos ya traen el tope de reporte_con_ritmo. Los de seguridad
  -- infantil se guardan siempre: despues de 10 correos en una hora por la misma
  -- cuenta, el resto entra en la cola critica sin mandar otro. Los que llegan en
  -- un mismo envio se cuentan por orden de id.
  IF NEW.reason = 'child_safety'::public.report_reason AND (
    SELECT count(*)
      FROM public.reports r
     WHERE r.reporter_id = NEW.reporter_id
       AND r.reason = 'child_safety'::public.report_reason
       AND r.created_at > pg_catalog.now() - interval '1 hour'
       AND (r.created_at <> NEW.created_at OR r.id < NEW.id)
  ) >= 10 THEN
    RETURN NEW;
  END IF;

  SELECT decrypted_secret
    INTO v_secret
    FROM vault.decrypted_secrets
   WHERE name = 'webhook_secret';

  IF v_secret IS NULL THEN
    RAISE WARNING 'webhook_secret no esta en Vault; no se notifica el reporte id=%', NEW.id;
    RETURN NEW;
  END IF;

  -- Mismo sobre que emite un Database Webhook de Supabase, porque
  -- apps/web/app/api/admin/report-webhook/route.ts espera exactamente esa forma.
  v_cuerpo := jsonb_build_object(
    'type',       'INSERT',
    'table',      'reports',
    'schema',     'public',
    'record',     to_jsonb(NEW),
    'old_record', null
  );

  -- La firma: HMAC-SHA256 de «hora.cuerpo» con el mismo secreto. pg_net manda el
  -- cuerpo como su texto, que es el que se firma. Si no se puede firmar, el aviso
  -- sale igual con el secreto, como siempre.
  BEGIN
    v_hora := floor(extract(epoch FROM clock_timestamp()))::bigint::text;
    v_firma := jsonb_build_object(
      'x-webhook-timestamp', v_hora,
      'x-webhook-signature', 'sha256=' || encode(extensions.hmac(
        convert_to(v_hora || '.' || v_cuerpo::text, 'UTF8'), convert_to(v_secret, 'UTF8'), 'sha256'), 'hex')
    );
  EXCEPTION WHEN OTHERS THEN
    v_firma := '{}'::jsonb;
    RAISE WARNING 'el aviso del reporte id=% sale sin firma (sqlstate %)', NEW.id, SQLSTATE;
  END;

  PERFORM net.http_post(
    url     := 'https://vicinomarket.com/api/admin/report-webhook',
    headers := jsonb_build_object(
      'Content-Type',     'application/json',
      'x-webhook-secret', v_secret
    ) || v_firma,
    body    := v_cuerpo,
    -- 5000 ms (el default de pg_net) no alcanza para un arranque en frio. Mismo
    -- criterio que 20260826061500_pg_net_timeouts_for_cron_jobs.sql.
    timeout_milliseconds := 30000
  );

  RETURN NEW;

EXCEPTION WHEN OTHERS THEN
  -- Se traga el error a proposito: que la notificacion falle no puede abortar el
  -- INSERT y dejar a una persona sin poder reportar. El precio es que el fallo
  -- solo queda en el log de Postgres y en net._http_response — que es justo la
  -- ceguera de fondo de este proyecto. La solucion real es una alerta sobre las
  -- respuestas no-2xx, no un parche mas en este trigger.
  RAISE WARNING 'fallo al notificar el reporte id=%: % (sqlstate %)',
                NEW.id, SQLERRM, SQLSTATE;
  RETURN NEW;
END;
$function$;

COMMENT ON FUNCTION public.notify_report_created() IS
  'Disparador AFTER INSERT de reports. Manda el aviso a /api/admin/report-webhook con el secreto de Vault y, ademas, la hora y la firma HMAC-SHA256 de «hora.cuerpo». Hasta 10 de seguridad infantil por cuenta y hora.';

-- CREATE OR REPLACE deja los permisos como estaban: la corre el disparador, no una sesion.
DO $verifica$
DECLARE
  v_funcion oid := 'public.notify_report_created()'::regprocedure;
BEGIN
  IF has_function_privilege('anon', v_funcion, 'EXECUTE') OR has_function_privilege('authenticated', v_funcion, 'EXECUTE') THEN
    RAISE EXCEPTION 'permisos: notify_report_created no quedo como se esperaba (20261231002600)';
  END IF;
END
$verifica$;
