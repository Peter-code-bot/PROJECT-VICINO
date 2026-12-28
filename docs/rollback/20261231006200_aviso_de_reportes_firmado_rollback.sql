-- Reversion de 20261231006200_aviso_de_reportes_firmado.sql
--
-- Devuelve notify_report_created a como estaba: manda el aviso solo con el secreto. La web acepta las dos formas, asi que no
-- hay que publicar nada. No hay que correrla si el secreto ya dejo de mandarse en otra migracion: esa se revierte primero.
--
-- Se corre a mano como postgres, entera: el BEGIN y el COMMIT la hacen una sola transaccion. Se puede correr dos veces.

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $guarda$
DECLARE
  v_cuerpo text;
BEGIN
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_cuerpo
    FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure('public.notify_report_created()');
  IF v_cuerpo IS DISTINCT FROM 'eaaaff163864940a915ca9337337eb9b' AND v_cuerpo IS DISTINCT FROM 'f4666806cef40316fa175b3bc95f18c7' THEN
    RAISE EXCEPTION 'notify_report_created cambio despues de esta migracion (%): revierte antes la que la cambio', coalesce(v_cuerpo, 'no existe');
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
  v_secret text;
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

  PERFORM net.http_post(
    url     := 'https://vicinomarket.com/api/admin/report-webhook',
    headers := jsonb_build_object(
      'Content-Type',     'application/json',
      'x-webhook-secret', v_secret
    ),
    -- Mismo sobre que emite un Database Webhook de Supabase, porque
    -- apps/web/app/api/admin/report-webhook/route.ts espera exactamente esa forma.
    body    := jsonb_build_object(
      'type',       'INSERT',
      'table',      'reports',
      'schema',     'public',
      'record',     to_jsonb(NEW),
      'old_record', null
    ),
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

COMMENT ON FUNCTION public.notify_report_created() IS NULL;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231006200';

COMMIT;
