-- Segundo factor en tres acciones del panel de administracion, con interruptor.
--
-- NACE APAGADO: al aplicarla no cambia nada para nadie. Cada admin inscribe su app
-- de autenticacion en /admin/segundo-factor y con ella su sesion sube a aal2.
-- Prendido, la base pide ese nivel, igual desde el panel que desde la API, para:
--
--   1. Suspender o restaurar una cuenta (profiles.is_hidden), tambien cuando
--      ocurre al resolver un reporte.
--   2. Registrar una denuncia ante la autoridad (critical_reports).
--   3. Resolver una disputa (resolve_dispute_admin).
--
-- Dar o quitar roles no esta aqui porque a la base no le llega la sesion del
-- admin: admin_set_user_role_secure solo la ejecuta service_role. Ahi lo pide la
-- accion del servidor (apps/web/app/admin/users/actions.ts), con este mismo
-- interruptor.
--
-- EL INTERRUPTOR se mueve desde el SQL Editor y vale desde la siguiente accion:
--
--   UPDATE vicino_guard.segundo_factor_panel SET exigir = true WHERE id;
--   UPDATE vicino_guard.segundo_factor_panel SET exigir = false WHERE id;
--
-- No se deja prender mientras a un admin le falte configurar su segundo factor:
-- asi nadie se queda sin esas acciones por sorpresa. Repetir la migracion no lo
-- mueve. Apagarlo no quita el segundo factor de quien ya lo tiene.
--
-- Por que un disparador en profiles y no una linea en cada funcion: is_hidden es
-- el punto por el que pasan todos los caminos, y las funciones de moderacion se
-- pueden cambiar sin perder la regla.
--
-- Que NO cambia: quien puede leer, el rol que pide cada accion, lo que hace un
-- moderador, el resto de los reportes, ni service_role y el SQL Editor, que no
-- traen usuario. Un reporte de seguridad infantil lo crea cualquier persona en
-- su sesion normal y handle_child_safety_report da de alta su fila en
-- critical_reports: por eso el alta se limita con una politica, que no alcanza a
-- esa funcion, y no con un disparador.
--
-- El rechazo es 42501 con HINT 'segundo_factor'. La app lo reconoce por el HINT
-- (apps/web/lib/admin/exigir-segundo-factor.ts): si cambia aqui, cambia alla.
--
-- Orden con la app: da igual cual va primero. Sin esta migracion la app no exige
-- nada; sin la app, nadie tiene donde configurar su segundo factor y el interruptor
-- no se deja prender.
--
-- NUMERO. Se llamo 20261223100000. En produccion entra despues de otras de numero
-- mayor y en una base nueva, antes: da igual, porque ninguna escribe lo que toca esta.
--
-- OBLIGACION. Una funcion que oculte cuentas dentro de la sesion de una persona
-- (por ejemplo, un disparador de reports) recibira este rechazo si esa sesion no
-- es aal2 y el interruptor esta prendido. Hoy no hay ninguna:
-- handle_child_safety_report no oculta personas.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica.
-- Reversion: docs/rollback/20261231001500_segundo_factor_acciones_admin_rollback.sql
-- Prueba: scripts/test-segundo-factor-acciones-sql.ts
-- Idempotente.

SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 0. resolve_dispute_admin es la que esta migracion conoce
-- ---------------------------------------------------------------------------
DO $preflight$
DECLARE
  v_cuerpo text;
BEGIN
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_cuerpo
    FROM pg_catalog.pg_proc p
   WHERE p.oid = to_regprocedure('public.resolve_dispute_admin(uuid, public.dispute_status, text)');
  -- El vigente, el mismo con los comentarios del repo y el que deja este archivo.
  IF v_cuerpo IS NULL OR v_cuerpo NOT IN (
    '791c987b323fb6e27e9c5fee28520575',
    'f9faa822beda510ca66e0a6c366b1c67',
    '40d0f3a5faeef9e8ce1f857480345c04'
  ) THEN
    RAISE EXCEPTION 'resolve_dispute_admin no es la conocida (%): parte de su cuerpo vivo y rehaz esta migracion',
      coalesce(v_cuerpo, 'no existe');
  END IF;
END
$preflight$;

-- ---------------------------------------------------------------------------
-- 1. El interruptor: una sola fila que solo mueve el dueno de la base
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS vicino_guard.segundo_factor_panel (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  exigir boolean NOT NULL DEFAULT false
);

COMMENT ON TABLE vicino_guard.segundo_factor_panel IS
  'Interruptor del segundo factor en las acciones delicadas del panel. exigir = false: no se le pide a nadie.';

ALTER TABLE vicino_guard.segundo_factor_panel ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE vicino_guard.segundo_factor_panel FROM PUBLIC, anon, authenticated, service_role;

INSERT INTO vicino_guard.segundo_factor_panel DEFAULT VALUES ON CONFLICT DO NOTHING;

-- Solo cuenta la app de codigos (totp) ya activada: es lo unico que maneja la pantalla.
CREATE OR REPLACE FUNCTION vicino_guard.segundo_factor_con_todos()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
  v_admins integer;
  v_faltan integer;
BEGIN
  IF NEW.exigir AND OLD.exigir IS DISTINCT FROM true THEN
    SELECT count(*),
           count(*) FILTER (WHERE NOT EXISTS (
             SELECT 1 FROM auth.mfa_factors f
              WHERE f.user_id = r.user_id
                AND f.factor_type::text = 'totp' AND f.status::text = 'verified'))
      INTO v_admins, v_faltan
      FROM public.user_roles r
     WHERE r.role = 'admin';
    IF v_faltan > 0 THEN
      RAISE EXCEPTION 'El segundo factor sigue apagado: a % de % admins les falta configurarlo en /admin/segundo-factor.',
        v_faltan, v_admins;
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

COMMENT ON FUNCTION vicino_guard.segundo_factor_con_todos() IS
  'Disparador BEFORE: no deja prender el interruptor mientras a un admin le falte su segundo factor.';

REVOKE ALL ON FUNCTION vicino_guard.segundo_factor_con_todos() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE TRIGGER segundo_factor_con_todos
  BEFORE INSERT OR UPDATE ON vicino_guard.segundo_factor_panel
  FOR EACH ROW EXECUTE FUNCTION vicino_guard.segundo_factor_con_todos();

-- Contesta que no solo a un admin y con el interruptor apagado. En lo demas, que si:
-- tambien si faltara la fila, y quien no es admin no averigua como esta.
CREATE OR REPLACE FUNCTION public.segundo_factor_exigido()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT NOT (
    public.has_role((SELECT auth.uid()), 'admin'::public.app_role)
    AND EXISTS (SELECT 1 FROM vicino_guard.segundo_factor_panel p WHERE NOT p.exigir)
  );
$function$;

COMMENT ON FUNCTION public.segundo_factor_exigido() IS
  'Si a la sesion se le exige segundo factor en las acciones delicadas del panel. A quien no es admin siempre le contesta que si.';

REVOKE ALL ON FUNCTION public.segundo_factor_exigido() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.segundo_factor_exigido() TO authenticated;

-- ---------------------------------------------------------------------------
-- 2. La guardia. Corre con los permisos del dueno para poder leer el interruptor:
--    apagado, no detiene a nadie, sea o no admin
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION vicino_guard.exigir_segundo_factor()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  -- service_role, el SQL Editor y pg_cron no traen usuario: no se les pide.
  IF (auth.uid() IS NOT NULL OR coalesce(auth.role(), '') IN ('anon', 'authenticated'))
     AND coalesce(auth.jwt()->>'aal', '') <> 'aal2'
     AND NOT EXISTS (SELECT 1 FROM vicino_guard.segundo_factor_panel p WHERE NOT p.exigir) THEN
    RAISE EXCEPTION 'Esta accion pide el segundo factor.'
      USING ERRCODE = '42501', HINT = 'segundo_factor';
  END IF;
  RETURN NEW;
END;
$function$;

COMMENT ON FUNCTION vicino_guard.exigir_segundo_factor() IS
  'Disparador BEFORE: con el interruptor prendido, una sesion de usuario sin segundo factor (aal2) recibe 42501 con HINT segundo_factor.';

-- Un disparador no necesita EXECUTE de quien escribe: solo se mira al crearlo.
REVOKE ALL ON FUNCTION vicino_guard.exigir_segundo_factor() FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Suspender y restaurar cuentas
-- ---------------------------------------------------------------------------
-- Los BEFORE corren por orden de nombre: con aa_ va antes que los demas. Sin
-- WHEN a proposito: pedir lo que ya esta se contesta igual.
CREATE OR REPLACE TRIGGER aa_exigir_segundo_factor
  BEFORE UPDATE OF is_hidden ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION vicino_guard.exigir_segundo_factor();

-- ---------------------------------------------------------------------------
-- 4. Denuncias ante la autoridad
-- ---------------------------------------------------------------------------
-- Con una politica, un UPDATE rechazado seria "0 filas" sin aviso; el disparador
-- contesta con un error claro.
CREATE OR REPLACE TRIGGER aa_exigir_segundo_factor
  BEFORE UPDATE ON public.critical_reports
  FOR EACH ROW EXECUTE FUNCTION vicino_guard.exigir_segundo_factor();

-- RESTRICTIVE: se suma a admins_insert_critical_reports, que sigue pidiendo el rol.
DROP POLICY IF EXISTS critical_reports_alta_con_segundo_factor ON public.critical_reports;
CREATE POLICY critical_reports_alta_con_segundo_factor
  ON public.critical_reports AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK ((SELECT auth.jwt()->>'aal') = 'aal2' OR NOT (SELECT public.segundo_factor_exigido()));

-- ---------------------------------------------------------------------------
-- 5. Disputas. El cuerpo es el vigente mas la comprobacion del nivel
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.resolve_dispute_admin(
  p_dispute_id uuid,
  p_decision public.dispute_status,
  p_nota text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_updated_id UUID;
  v_actor UUID := auth.uid();
BEGIN
  IF NOT has_role(v_actor, 'admin'::public.app_role) THEN
    RAISE EXCEPTION 'forbidden: admin role required';
  END IF;

  -- Primero el rol: quien no es admin recibe la respuesta de siempre.
  IF coalesce(auth.jwt()->>'aal', '') <> 'aal2' AND public.segundo_factor_exigido() THEN
    RAISE EXCEPTION 'Esta accion pide el segundo factor.'
      USING ERRCODE = '42501', HINT = 'segundo_factor';
  END IF;

  IF p_decision NOT IN ('resolved_buyer', 'resolved_seller', 'closed') THEN
    RAISE EXCEPTION 'invalid decision: %', p_decision;
  END IF;

  UPDATE disputes
  SET status      = p_decision,
      resolucion  = NULLIF(p_nota, ''),
      admin_id    = v_actor,
      resolved_at = now()
  WHERE id = p_dispute_id
    AND status IN ('open', 'under_review')
  RETURNING id INTO v_updated_id;

  IF v_updated_id IS NULL THEN
    RAISE EXCEPTION 'dispute not found or already resolved' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO audit_log (actor_id, action, target_type, target_id, metadata)
  VALUES (
    v_actor,
    'resolve_dispute',
    'dispute',
    p_dispute_id::text,
    jsonb_build_object('decision', p_decision::text, 'nota', p_nota)
  );

  RETURN v_updated_id;
END;
$function$;

-- ---------------------------------------------------------------------------
-- 6. Verificacion: si algo no quedo como se dice arriba, no se aplica nada
-- ---------------------------------------------------------------------------
DO $verify$
DECLARE
  v_guardia constant oid := 'vicino_guard.exigir_segundo_factor()'::regprocedure;
  v_interruptor constant oid := 'public.segundo_factor_exigido()'::regprocedure;
  v_disputa constant oid := 'public.resolve_dispute_admin(uuid, public.dispute_status, text)'::regprocedure;
  v_columna constant text := (
    SELECT a.attnum::text FROM pg_catalog.pg_attribute a
     WHERE a.attrelid = 'public.profiles'::regclass AND a.attname = 'is_hidden' AND NOT a.attisdropped);
  v record;
BEGIN
  -- Este como este: repetir la migracion no lo mueve, asi que aqui no se mira su valor.
  IF (SELECT count(*) FROM vicino_guard.segundo_factor_panel) <> 1
     OR NOT (SELECT c.relrowsecurity FROM pg_catalog.pg_class c
              WHERE c.oid = 'vicino_guard.segundo_factor_panel'::regclass)
     OR EXISTS (
       SELECT 1 FROM unnest(ARRAY['anon', 'authenticated', 'service_role']::name[]) AS t (rol)
        WHERE has_table_privilege(t.rol, 'vicino_guard.segundo_factor_panel', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')
     ) THEN
    RAISE EXCEPTION 'al interruptor del segundo factor le falta su fila o la API lo puede tocar';
  END IF;

  -- tgtype 23 = por fila (1) + BEFORE (2) + INSERT (4) + UPDATE (16).
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger g
     WHERE g.tgrelid = 'vicino_guard.segundo_factor_panel'::regclass AND g.tgname = 'segundo_factor_con_todos'
       AND g.tgfoid = 'vicino_guard.segundo_factor_con_todos()'::regprocedure
       AND g.tgenabled::text = 'O' AND g.tgtype::int = 23 AND g.tgqual IS NULL AND g.tgattr::text = ''
  ) THEN
    RAISE EXCEPTION 'el interruptor del segundo factor se podria prender sin comprobar a los admins';
  END IF;

  IF NOT (SELECT p.prosecdef FROM pg_catalog.pg_proc p WHERE p.oid = v_interruptor)
     OR has_function_privilege('anon', v_interruptor, 'EXECUTE')
     OR has_function_privilege('service_role', v_interruptor, 'EXECUTE')
     OR NOT has_function_privilege('authenticated', v_interruptor, 'EXECUTE') THEN
    RAISE EXCEPTION 'leer el interruptor del segundo factor debe ser SECURITY DEFINER y solo de authenticated';
  END IF;

  -- tgtype 19 = por fila (1) + BEFORE (2) + UPDATE (16).
  FOR v IN
    SELECT * FROM (VALUES
      ('public.profiles'::regclass, coalesce(v_columna, 'falta')),
      ('public.critical_reports'::regclass, '')
    ) AS t (tabla, columnas)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_trigger g
       WHERE g.tgrelid = v.tabla AND g.tgname = 'aa_exigir_segundo_factor'
         AND g.tgfoid = v_guardia AND g.tgenabled::text = 'O' AND g.tgtype::int = 19
         AND g.tgqual IS NULL AND g.tgattr::text = v.columnas
    ) THEN
      RAISE EXCEPTION 'falta, esta apagado o no es el esperado el disparador del segundo factor en %', v.tabla;
    END IF;
  END LOOP;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_policies p
     WHERE p.schemaname = 'public' AND p.tablename = 'critical_reports'
       AND p.policyname = 'critical_reports_alta_con_segundo_factor'
       AND p.permissive = 'RESTRICTIVE' AND p.cmd = 'INSERT'
       AND p.roles = ARRAY['authenticated']::name[]
       AND p.with_check LIKE '%aal2%' AND p.with_check LIKE '%segundo_factor_exigido%'
  ) OR NOT (SELECT c.relrowsecurity FROM pg_catalog.pg_class c WHERE c.oid = 'public.critical_reports'::regclass) THEN
    RAISE EXCEPTION 'critical_reports: el alta no quedo limitada por el segundo factor';
  END IF;

  IF NOT (SELECT p.prosecdef FROM pg_catalog.pg_proc p WHERE p.oid = v_guardia)
     OR has_function_privilege('anon', v_guardia, 'EXECUTE')
     OR has_function_privilege('authenticated', v_guardia, 'EXECUTE') THEN
    RAISE EXCEPTION 'la guardia del segundo factor debe ser SECURITY DEFINER y no ejecutable por el cliente';
  END IF;

  IF NOT (SELECT p.prosecdef AND p.prosrc LIKE '%segundo_factor_exigido()%' FROM pg_catalog.pg_proc p WHERE p.oid = v_disputa)
     OR has_function_privilege('anon', v_disputa, 'EXECUTE')
     OR NOT has_function_privilege('authenticated', v_disputa, 'EXECUTE') THEN
    RAISE EXCEPTION 'resolve_dispute_admin no quedo con el segundo factor o cambio de permisos';
  END IF;
END
$verify$;

NOTIFY pgrst, 'reload schema';
