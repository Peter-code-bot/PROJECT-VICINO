-- Los recordatorios de cita y las ofertas recibidas tambien suenan en el telefono.
--
-- Hasta hoy solo encendian la campana de la app: el aviso al telefono sale de messages,
-- appointments y sale_confirmations, no de notifications.
--
-- Solo estos tres tipos. Los demas se quedan en la campana, y dos ya suenan por otro lado:
-- cita_agendada (desde appointments) y cita_cancelada (desde el mensaje del chat). Ponerlos
-- aqui haria sonar el telefono dos veces.
--
-- ORDEN: antes, desplegar la funcion send-push que acepta notifications. Al reves no se
-- pierde nada: la campana sigue igual, el telefono no suena y send-push contesta 400.
--
-- Reversion: docs/rollback/20261222224103_avisos_de_la_campana_al_telefono_rollback.sql
-- Sin BEGIN/COMMIT: la transaccion la pone quien la corre. Se puede repetir.

-- Mismo molde que las demas call_send_push_on_* (20260826090000): la llave sale de Vault en
-- cada aviso, y si algo falla el aviso de la campana se guarda igual.
CREATE OR REPLACE FUNCTION public.call_send_push_on_notification()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_key text;
BEGIN
  -- Al telefono solo llega lo que escribe el sistema: los recordatorios entran con la llave
  -- de servicio, sin sesion, y las ofertas desde otro disparador. Un aviso que escribe una
  -- persona con su sesion se queda en la campana.
  IF auth.uid() IS NOT NULL AND pg_trigger_depth() < 2 THEN
    RETURN NEW;
  END IF;

  SELECT decrypted_secret INTO v_key
    FROM vault.decrypted_secrets WHERE name = 'service_role_key';

  IF v_key IS NULL THEN
    RAISE WARNING 'service_role_key not in vault; skipping push for notification id=%', NEW.id;
    RETURN NEW;
  END IF;

  PERFORM net.http_post(
    url     := 'https://oxxdkwywprkfghhbnoto.supabase.co/functions/v1/send-push',
    headers := jsonb_build_object(
      'Content-Type',  'application/json',
      'Authorization', 'Bearer ' || v_key
    ),
    body    := jsonb_build_object(
      'type', 'INSERT', 'table', 'notifications', 'schema', 'public',
      'record', to_jsonb(NEW), 'old_record', null
    ),
    timeout_milliseconds := 30000
  );

  RETURN NEW;

EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'push dispatch failed for notification id=%: % (sqlstate %)',
                NEW.id, SQLERRM, SQLSTATE;
  RETURN NEW;
END;
$fn$;

-- Funcion interna de disparador, nunca RPC.
REVOKE EXECUTE ON FUNCTION public.call_send_push_on_notification() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER push_on_notification_pgnet
  AFTER INSERT ON public.notifications
  FOR EACH ROW
  WHEN (NEW.tipo IN ('recordatorio_cita_1d', 'recordatorio_cita_1h', 'solicitud_oferta'))
  EXECUTE FUNCTION public.call_send_push_on_notification();

-- VERIFY (solo lectura):
--   SELECT t.tgname, t.tgenabled, p.prosecdef,
--          has_function_privilege('authenticated', p.oid, 'EXECUTE') AS la_llama_el_cliente
--     FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
--    WHERE t.tgrelid = 'public.notifications'::regclass AND NOT t.tgisinternal;
--   -- esperado: push_on_notification_pgnet, O, true, false
