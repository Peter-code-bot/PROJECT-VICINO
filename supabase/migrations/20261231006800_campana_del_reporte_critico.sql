-- Un reporte que entra a la cola critica tambien deja un aviso en la campana de cada admin, ademas del correo de siempre.
--
--   vicino_guard.avisa_reporte_critico()     nueva. A cada persona con el rol admin que no tenga ya uno sin leer le deja un aviso
--                                            de tipo moderacion_urgente. Solo la usa su disparador.
--   trg_critical_reports_avisa_en_campana    nuevo. Despues de cada fila que entra en critical_reports.
--
-- Solo admin: a quien nada mas modera, esa pagina no le abre. El aviso no dice de que se trata, sobre que ni quien reporto, y no
-- guarda ningun id. Con uno sin leer basta: el siguiente sale cuando ya se leyo. Dos reportes en el mismo instante pueden dejar
-- dos, que es mejor que hacer esperar a quien reporta.
--
-- NUNCA DETIENE EL REPORTE. Si no se puede avisar, se anota en el registro de la base y el reporte, lo que oculta, su fila en la
-- cola y el correo siguen igual. Quien reporta no ve nada distinto.
--
-- NO SUENA EN EL TELEFONO. Los tipos que suenan estan en push_on_notification_pgnet (20261231002500) y este no esta. notifications
-- no limita los tipos.
--
-- ORDEN CON LA WEB: da igual. La que no conoce el tipo lo enseña con el icono de un mensaje, y al tocarlo solo lo marca como leido.
--
-- FRENO. Tiene que estar la cola critica, y la funcion no estar, o ser esta.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261231006800_campana_del_reporte_critico_rollback.sql
-- Prueba: scripts/test-campana-del-reporte-critico-sql.ts

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v_md5 text := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
                  WHERE p.oid = to_regprocedure('vicino_guard.avisa_reporte_critico()'));
BEGIN
  IF to_regclass('public.critical_reports') IS NULL OR to_regclass('public.notifications') IS NULL THEN
    RAISE EXCEPTION 'falta critical_reports o notifications. No se aplica nada.';
  END IF;
  IF v_md5 IS NOT NULL AND v_md5 <> '808127712958fb6a09fae5b1673a198a' THEN
    RAISE EXCEPTION 'el cuerpo vivo de vicino_guard.avisa_reporte_critico() no es el revisado (md5 %). No se aplica nada.', v_md5;
  END IF;
END
$freno$;

-- lock_timeout: si algo tiene tomada la fila de un admin, el aviso se deja y el reporte no espera.
CREATE OR REPLACE FUNCTION vicino_guard.avisa_reporte_critico()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '1s'
AS $function$
DECLARE
  v_para uuid;
BEGIN
  FOR v_para IN
    SELECT DISTINCT ur.user_id
      FROM public.user_roles ur
     WHERE ur.role = 'admin'::public.app_role
       AND NOT EXISTS (
         SELECT 1 FROM public.notifications n
          WHERE n.user_id = ur.user_id AND n.tipo = 'moderacion_urgente' AND n.leida IS NOT TRUE)
  LOOP
    -- Que a uno no le llegue no deja sin aviso a los demas.
    BEGIN
      INSERT INTO public.notifications (user_id, tipo, titulo, mensaje)
      VALUES (v_para, 'moderacion_urgente', 'Hay algo urgente por revisar', 'Ábrelo para ver qué es y qué hacer.');
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'avisa_reporte_critico: no le llego a un admin (%)', SQLSTATE;
    END;
  END LOOP;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'avisa_reporte_critico: no le llego a nadie (%)', SQLSTATE;
  RETURN NULL;
END
$function$;

COMMENT ON FUNCTION vicino_guard.avisa_reporte_critico() IS
  'AFTER INSERT en critical_reports (trg_critical_reports_avisa_en_campana). Deja en la campana de cada admin que no tenga uno sin leer un aviso moderacion_urgente, que no dice de que se trata y abre la cola critica. No suena en el telefono. Si falla, el reporte sigue.';

REVOKE ALL ON FUNCTION vicino_guard.avisa_reporte_critico() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE TRIGGER trg_critical_reports_avisa_en_campana
  AFTER INSERT ON public.critical_reports
  FOR EACH ROW EXECUTE FUNCTION vicino_guard.avisa_reporte_critico();

-- Lo que tiene que quedar. Si algo no cuadra, no se aplica nada.
DO $verify$
DECLARE
  v_rol text;
BEGIN
  -- El md5 tambien dice que los acentos llegaron bien. Corre como el dueño de notifications: ahi RLS no le esconde filas.
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                  WHERE p.oid = 'vicino_guard.avisa_reporte_critico()'::regprocedure AND p.prosecdef
                    AND md5(replace(p.prosrc, chr(13), '')) = '808127712958fb6a09fae5b1673a198a'
                    AND p.proconfig @> ARRAY['search_path=""', 'lock_timeout=1s']
                    AND p.proowner = (SELECT c.relowner FROM pg_catalog.pg_class c WHERE c.oid = 'public.notifications'::regclass)
                    AND p.proowner = (SELECT c.relowner FROM pg_catalog.pg_class c WHERE c.oid = 'public.user_roles'::regclass)) THEN
    RAISE EXCEPTION 'vicino_guard.avisa_reporte_critico() no quedo como se esperaba';
  END IF;
  FOREACH v_rol IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF has_function_privilege(v_rol, 'vicino_guard.avisa_reporte_critico()', 'EXECUTE') THEN
      RAISE EXCEPTION '% puede ejecutar vicino_guard.avisa_reporte_critico()', v_rol;
    END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t
                  WHERE t.tgrelid = 'public.critical_reports'::regclass AND t.tgname = 'trg_critical_reports_avisa_en_campana'
                    AND t.tgfoid = 'vicino_guard.avisa_reporte_critico()'::regprocedure AND t.tgenabled = 'O') THEN
    RAISE EXCEPTION 'falta el disparador trg_critical_reports_avisa_en_campana';
  END IF;
END
$verify$;
