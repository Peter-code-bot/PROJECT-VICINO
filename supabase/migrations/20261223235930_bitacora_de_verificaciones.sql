-- Verificaciones: la bitacora de sus cambios de estado la garantiza la base.
--
-- Cuando una persona del equipo cambia el estado de la verificacion de otra, su fila de audit_log
-- va en la misma transaccion: quien, cual, de quien, de que estado y a cual. Se guardan los dos o
-- ninguno.
--
-- Una sola fila por cambio. approve_verification_atomic y reject_verification_atomic escriben la
-- suya y corren como su dueno; el disparador mira lo que se escribe con el rol de la sesion. Por
-- eso una funcion nueva SECURITY DEFINER que cambie el estado tiene que anotarlo ella.
--
-- Que NO se anota: lo que cada quien hace con la suya, lo que hace el servidor sin una persona (el
-- analisis automatico y la purga de documentos) ni ningun dato del documento.
--
-- Que NO cambia: quien ve, manda o decide una verificacion, los permisos, las politicas, la
-- insignia ni ninguna fila.
--
-- Orden con la app: ninguno, la app no cambia.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261223235930_bitacora_de_verificaciones_rollback.sql
-- Prueba: scripts/test-bitacora-de-verificaciones-sql.ts

SET LOCAL lock_timeout = '5s';

DO $preflight$
DECLARE
  v_firma text;
BEGIN
  FOREACH v_firma IN ARRAY ARRAY[
    'public.approve_verification_atomic(uuid,uuid)',
    'public.reject_verification_atomic(uuid,text)'
  ] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_proc p
       WHERE p.oid = to_regprocedure(v_firma) AND p.prosecdef
         AND p.prosrc LIKE '%INSERT INTO public.audit_log%'
    ) THEN
      RAISE EXCEPTION '% no corre como su dueno o no escribe su fila: falta aplicar 20261221201500_moderacion_permisos_del_equipo', v_firma;
    END IF;
  END LOOP;
END
$preflight$;

CREATE OR REPLACE FUNCTION vicino_guard.cambio_de_verificacion_se_anota()
 RETURNS trigger
 LANGUAGE plpgsql
 VOLATILE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  -- Sin estado es lo mismo que pendiente. En una fila nueva, OLD.status vale NULL.
  IF auth.uid() = NEW.user_id
     OR coalesce(NEW.status, 'pending') = coalesce(OLD.status, 'pending') THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.audit_log (actor_id, action, target_type, target_id, metadata)
  VALUES (
    auth.uid(),
    'change_verification_status',
    'verification',
    NEW.id::text,
    jsonb_build_object('userId', NEW.user_id, 'from', OLD.status, 'to', NEW.status)
  );
  RETURN NULL;
END;
$function$;

COMMENT ON FUNCTION vicino_guard.cambio_de_verificacion_se_anota() IS
  'Disparador AFTER INSERT OR UPDATE de seller_verification. Anota en audit_log (change_verification_status) el cambio de estado que una persona hace en la verificacion de otra, en la misma transaccion.';

REVOKE ALL ON FUNCTION vicino_guard.cambio_de_verificacion_se_anota() FROM PUBLIC, anon, authenticated, service_role;

-- current_user es quien ejecuta la sentencia: dentro de las funciones del panel, su dueno.
CREATE OR REPLACE TRIGGER trg_seller_verification_anota_cambio
  AFTER INSERT OR UPDATE ON public.seller_verification
  FOR EACH ROW
  WHEN (current_user = 'authenticated')
  EXECUTE FUNCTION vicino_guard.cambio_de_verificacion_se_anota();

-- Comprobacion: si algo no cuadra, se deshace todo.
DO $verify$
DECLARE
  v_funcion constant regprocedure := 'vicino_guard.cambio_de_verificacion_se_anota()';
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger tg
     WHERE tg.tgrelid = 'public.seller_verification'::regclass
       AND tg.tgname = 'trg_seller_verification_anota_cambio'
       AND tg.tgfoid = v_funcion AND tg.tgenabled = 'O'
  ) THEN
    RAISE EXCEPTION 'falta el disparador trg_seller_verification_anota_cambio';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_funcion AND p.prosecdef)
     OR has_function_privilege('anon', v_funcion, 'EXECUTE')
     OR has_function_privilege('authenticated', v_funcion, 'EXECUTE') THEN
    RAISE EXCEPTION '% tiene que ser SECURITY DEFINER y no poderse llamar con una sesion', v_funcion;
  END IF;
END
$verify$;
