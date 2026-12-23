-- Cuando un cliente escribe por WhatsApp, Instagram o Messenger, suena el telefono de la
-- tienda a la que le escribio.
--
--   1. Suena una vez por conversacion: cuando pasa de no tener nada sin leer a tener algo.
--      Despues de leerla vuelve a sonar. no_leidos solo sube con lo que escribe el cliente:
--      lo que contesta el negocio, los estados, lo editado, lo eliminado y los cambios de
--      numero no lo mueven.
--   2. El aviso dice que conversacion es, de que tienda y por que red. El texto y quien
--      escribio no salen de la base: el telefono los ensenaria con la pantalla bloqueada.
--   3. Juntar dos conversaciones de la misma persona no suena: lo que falta por leer ya sono.
--
-- Agrega un disparador a cada tabla. Las bandejas y sus funciones no cambian.
--
-- ORDEN: primero desplegar la funcion send-push que acepta estas dos tablas, y despues esta
-- migracion. Al reves los mensajes entran igual, pero send-push contesta 400 y nadie se
-- entera; una conversacion que quede asi no suena mientras no la lean. Con la web no hay
-- orden. Lo que ya estaba sin leer al aplicarla tampoco suena mientras no lo lean.
-- Necesita las dos bandejas (20261217100000 y 20261222235500): si falta una, falla entera.
--
-- Reversion: docs/rollback/20261228000800_avisos_de_las_redes_al_telefono_rollback.sql
-- Sin BEGIN/COMMIT: la transaccion la pone quien la corre. Se puede repetir.
-- Las pruebas: scripts/test-avisos-de-las-redes-al-telefono-sql.ts

SET LOCAL lock_timeout = '5s';

-- Mismo molde que las demas call_send_push_on_* (20260826090000): la llave sale de Vault en
-- cada aviso, y si algo falla el mensaje del cliente se guarda igual.
CREATE OR REPLACE FUNCTION public.call_send_push_on_unread_conversation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_pila text;
  v_key  text;
BEGIN
  -- Al juntarse dos conversaciones (20261227000700), la que queda recibe lo que falta por
  -- leer de la otra, y eso ya sono. La pila dice que funcion esta haciendo el cambio.
  GET DIAGNOSTICS v_pila = PG_CONTEXT;
  IF strpos(v_pila, 'whatsapp_unir_conversaciones(') > 0 THEN
    RETURN NEW;
  END IF;

  SELECT decrypted_secret INTO v_key
    FROM vault.decrypted_secrets WHERE name = 'service_role_key';

  IF v_key IS NULL THEN
    RAISE WARNING 'service_role_key not in vault; skipping push for % id=%', TG_TABLE_NAME, NEW.id;
    RETURN NEW;
  END IF;

  -- Nunca la fila entera: trae el numero, el nombre y lo ultimo que escribio el cliente.
  PERFORM net.http_post(
    url     := 'https://oxxdkwywprkfghhbnoto.supabase.co/functions/v1/send-push',
    headers := jsonb_build_object(
      'Content-Type',  'application/json',
      'Authorization', 'Bearer ' || v_key
    ),
    body    := jsonb_build_object(
      'type', 'UPDATE', 'table', TG_TABLE_NAME, 'schema', 'public',
      'record', jsonb_build_object(
        'id', NEW.id, 'negocio_id', NEW.negocio_id,
        -- Solo la tabla de Instagram y Messenger tiene esta columna.
        'plataforma', to_jsonb(NEW) ->> 'plataforma'
      ),
      'old_record', null
    ),
    timeout_milliseconds := 30000
  );

  RETURN NEW;

EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'push dispatch failed for % id=%: % (sqlstate %)',
                TG_TABLE_NAME, NEW.id, SQLERRM, SQLSTATE;
  RETURN NEW;
END;
$fn$;

-- Funcion interna de disparador, nunca RPC.
REVOKE EXECUTE ON FUNCTION public.call_send_push_on_unread_conversation() FROM PUBLIC, anon, authenticated;

-- Una conversacion nueva tambien pasa por aqui: nace en 0 y su primer mensaje la sube.
CREATE OR REPLACE TRIGGER push_on_unread_whatsapp_pgnet
  AFTER UPDATE OF no_leidos ON public.conversaciones_whatsapp
  FOR EACH ROW
  WHEN (OLD.no_leidos = 0 AND NEW.no_leidos > 0)
  EXECUTE FUNCTION public.call_send_push_on_unread_conversation();

CREATE OR REPLACE TRIGGER push_on_unread_meta_pgnet
  AFTER UPDATE OF no_leidos ON public.conversaciones_meta
  FOR EACH ROW
  WHEN (OLD.no_leidos = 0 AND NEW.no_leidos > 0)
  EXECUTE FUNCTION public.call_send_push_on_unread_conversation();

-- send-push suma lo que falta por leer de estas dos tablas al numero del icono, y las lee
-- como service_role. Dicho aqui para no depender de los permisos por defecto del proyecto.
GRANT SELECT (negocio_id, no_leidos) ON public.conversaciones_whatsapp TO service_role;
GRANT SELECT (negocio_id, no_leidos) ON public.conversaciones_meta     TO service_role;

-- VERIFY (solo lectura):
--   SELECT t.tgrelid::regclass, t.tgname, t.tgenabled, p.prosecdef,
--          has_function_privilege('authenticated', p.oid, 'EXECUTE') AS la_llama_el_cliente,
--          has_column_privilege('service_role', t.tgrelid, 'no_leidos', 'SELECT') AS send_push_la_cuenta
--     FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
--    WHERE p.proname = 'call_send_push_on_unread_conversation' ORDER BY 1;
--   -- esperado: una fila por tabla, con O, true, false, true
