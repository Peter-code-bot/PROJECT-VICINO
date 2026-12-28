-- Bitácora: conectar, pausar o reactivar una cuenta de Instagram o Messenger desde el panel deja su renglón.
--
--   connect_meta_channel                         la conectó, o la volvió a conectar, el equipo
--   pause_meta_channel, resume_meta_channel      la pausó o la reactivó
--
-- Con la misma forma que los números de WhatsApp (20261223160000) y en la misma transacción que el cambio: si el renglón no
-- se puede escribir, el cambio tampoco se hace. metadata lleva el negocio (userId) y la plataforma, nunca el identificador de
-- la cuenta ni su nombre.
--
-- Lo escriben dos disparadores de public.canales_meta, así que las funciones del panel no cambian. Solo anotan lo que hace un
-- administrador con su sesión: lo que conecta o suelta una tienda desde «Mis redes» no pasa por aquí.
--
-- Qué NO cambia: quién puede hacerlo, lo que contesta cada función, los permisos ni ninguna fila. Lo de antes no se anota. No
-- cambia los tipos.
--
-- ORDEN CON LA WEB: ninguno. La web no nombra nada de aquí y funciona igual con o sin ella.
-- Se puede repetir. Sin BEGIN/COMMIT: la transacción la pone quien la aplica.
-- Reversión: docs/rollback/20261231003700_bitacora_cuentas_de_redes_rollback.sql
-- Prueba: scripts/test-cuentas-de-redes-bitacora-sql.ts

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION vicino_guard.anota_cuenta_de_redes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  v_quien uuid := (SELECT auth.uid());
BEGIN
  IF v_quien IS NULL OR NOT public.has_role(v_quien, 'admin'::public.app_role) THEN
    RETURN NULL;
  END IF;
  INSERT INTO public.audit_log (actor_id, action, target_type, target_id, metadata)
  VALUES (
    v_quien,
    CASE WHEN TG_ARGV[0] = 'conectar' THEN 'connect_meta_channel'
         WHEN NEW.estado = 'activo'   THEN 'resume_meta_channel'
         ELSE 'pause_meta_channel' END,
    'meta_channel',
    NEW.id::text,
    jsonb_build_object('userId', NEW.negocio_id, 'plataforma', NEW.plataforma)
  );
  RETURN NULL;
END;
$function$;

COMMENT ON FUNCTION vicino_guard.anota_cuenta_de_redes() IS
  'Anota en audit_log lo que un administrador hace desde el panel con una cuenta de Instagram o Messenger: conectarla, pausarla o reactivarla.';

REVOKE ALL ON FUNCTION vicino_guard.anota_cuenta_de_redes() FROM PUBLIC, anon, authenticated, service_role;

-- conectado_por solo lo escribe quien conecta, y estado solo quien pausa o reactiva: cada llamada deja un renglón, uno solo.
CREATE OR REPLACE TRIGGER trg_canales_meta_anota_conectar
  AFTER INSERT OR UPDATE OF conectado_por ON public.canales_meta
  FOR EACH ROW EXECUTE FUNCTION vicino_guard.anota_cuenta_de_redes('conectar');

CREATE OR REPLACE TRIGGER trg_canales_meta_anota_estado
  AFTER UPDATE OF estado ON public.canales_meta
  FOR EACH ROW EXECUTE FUNCTION vicino_guard.anota_cuenta_de_redes('estado');

DO $verifica$
BEGIN
  IF (SELECT count(*) FROM pg_catalog.pg_trigger t
       WHERE t.tgrelid = 'public.canales_meta'::regclass
         AND t.tgfoid = 'vicino_guard.anota_cuenta_de_redes()'::regprocedure
         AND t.tgenabled = 'O') <> 2 THEN
    RAISE EXCEPTION 'los dos disparadores de la bitácora de cuentas no quedaron puestos';
  END IF;
  IF has_function_privilege('anon', 'vicino_guard.anota_cuenta_de_redes()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'vicino_guard.anota_cuenta_de_redes()', 'EXECUTE') THEN
    RAISE EXCEPTION 'anota_cuenta_de_redes la puede llamar alguien de fuera';
  END IF;
END
$verifica$;
