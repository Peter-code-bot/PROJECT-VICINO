-- Moderacion: lo que esta oculto y se reporto por seguridad infantil lo decide un admin.
--
-- Que queda: cerrar un reporte de algo asi, resuelto o desestimado, de uno en uno o todos a la
-- vez, es de un admin, igual que restaurarlo (20261222170000). Cuenta aunque el reporte de
-- seguridad infantil ya este cerrado, y un evento y su hilo cuentan como uno.
--
-- Que NO cambia: el equipo sigue cerrando todo lo demas, y puede ocultar y cerrar lo que siga a
-- la vista; las cuentas, que ya suspende solo un admin; lo propio, que no lo modera nadie; ni
-- ninguna fila.
--
-- Orden con la app: ninguno.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261223150000_seguridad_infantil_lo_decide_un_admin_rollback.sql
-- Prueba: scripts/test-seguridad-infantil-lo-decide-un-admin-sql.ts

SET LOCAL lock_timeout = '5s';

-- Las funciones que cambian son las conocidas. md5 del cuerpo sin retornos de carro: el
-- vigente el 22-dic-2026 y el que deja este archivo.
DO $preflight$
DECLARE
  v record;
  v_cuerpo text;
BEGIN
  IF to_regprocedure('vicino_guard.reportado_por_seguridad_infantil(text,uuid)') IS NULL THEN
    RAISE EXCEPTION 'falta aplicar 20261222170000_restauracion_y_resenas';
  END IF;

  FOR v IN
    SELECT * FROM (VALUES
      ('public.moderate_resolve_report_atomic(uuid,text,boolean,text)',
       '2c1c74d046dbd5c139e2377102192d06', 'c8a49940e3ac4772e764411cab6a2df7'),
      ('public.moderate_dismiss_reports_for_target_atomic(public.report_target_type,uuid)',
       '8cf094af29b20ea4d05f00048cacdb44', 'dae47060657e7b6789252964db15c42c')
    ) AS t (firma, vigente, nueva)
  LOOP
    SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_cuerpo
      FROM pg_proc p
     WHERE p.oid = to_regprocedure(v.firma);
    IF v_cuerpo IS DISTINCT FROM v.vigente AND v_cuerpo IS DISTINCT FROM v.nueva THEN
      RAISE EXCEPTION '% no es la conocida (%): parte de su cuerpo vivo y rehaz esta migracion',
        v.firma, coalesce(v_cuerpo, 'no existe');
    END IF;
  END LOOP;
END
$preflight$;

CREATE OR REPLACE FUNCTION vicino_guard.lo_decide_un_admin(p_tipo text, p_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = ''
AS $function$
  SELECT CASE p_tipo
           WHEN 'listing' THEN
             EXISTS (SELECT 1 FROM public.products_services x WHERE x.id = p_id AND x.is_hidden)
           WHEN 'review' THEN
             EXISTS (SELECT 1 FROM public.reviews x WHERE x.id = p_id AND x.is_hidden)
           WHEN 'message' THEN
             EXISTS (SELECT 1 FROM public.messages x WHERE x.id = p_id AND x.is_hidden)
           WHEN 'community_post' THEN
             EXISTS (SELECT 1 FROM public.community_posts x WHERE x.id = p_id AND x.is_hidden)
           WHEN 'community_event' THEN
             EXISTS (SELECT 1 FROM public.community_events x WHERE x.id = p_id AND x.oculto_por_moderacion)
           ELSE false
         END
     AND vicino_guard.reportado_por_seguridad_infantil(p_tipo, p_id);
$function$;

REVOKE ALL ON FUNCTION vicino_guard.lo_decide_un_admin(text, uuid)
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION vicino_guard.lo_decide_un_admin(text, uuid) IS
  'Si ese contenido esta oculto y alguien lo reporto por seguridad infantil, con el reporte abierto o cerrado. p_tipo es el del enum reports. De una cuenta siempre dice que no: suspenderla ya es de un admin. La usan las dos RPC que cierran reportes; ninguna sesion la puede ejecutar.';

-- Cuerpo de 20261221203600, con la regla.
CREATE OR REPLACE FUNCTION public.moderate_resolve_report_atomic(
  p_report_id uuid,
  p_status text,
  p_hide_target boolean DEFAULT false,
  p_notes text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := (SELECT auth.uid());
  v_is_admin boolean;
  v_is_mod boolean;
  v_target_type public.report_target_type;
  v_target_id uuid;
  v_mod_target text;
  v_notes text := nullif(btrim(coalesce(p_notes, '')), '');
  v_hide boolean := coalesce(p_hide_target, false);
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'forbidden: requiere sesion' USING ERRCODE = '42501';
  END IF;

  v_is_admin := public.has_role(v_actor, 'admin'::public.app_role);
  v_is_mod   := public.has_role(v_actor, 'moderator'::public.app_role);
  IF NOT (v_is_admin OR v_is_mod) THEN
    RAISE EXCEPTION 'forbidden: requiere admin o moderator' USING ERRCODE = '42501';
  END IF;

  IF p_report_id IS NULL OR p_status IS NULL OR p_status NOT IN ('resolved', 'dismissed') THEN
    RAISE EXCEPTION 'parametros de moderacion invalidos' USING ERRCODE = '22023';
  END IF;

  SELECT target_type, target_id
    INTO v_target_type, v_target_id
    FROM public.reports
   WHERE id = p_report_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'reporte no encontrado' USING ERRCODE = 'P0002';
  END IF;

  IF vicino_guard.contenido_es_de(v_actor, v_target_type::text, v_target_id) THEN
    RAISE EXCEPTION 'forbidden: contenido propio' USING ERRCODE = '42501';
  END IF;

  -- Antes de ocultar: lo que sigue a la vista lo puede ocultar y cerrar todo el equipo.
  IF NOT v_is_admin AND vicino_guard.lo_decide_un_admin(v_target_type::text, v_target_id) THEN
    RAISE EXCEPTION 'forbidden: reportado por seguridad infantil' USING ERRCODE = '42501';
  END IF;

  IF p_status = 'resolved' AND v_hide THEN
    v_mod_target := CASE v_target_type::text
      WHEN 'listing' THEN 'product'
      WHEN 'user' THEN 'profile'
      WHEN 'review' THEN 'review'
      WHEN 'message' THEN 'message'
      WHEN 'community_post' THEN 'community_post'
      WHEN 'community_event' THEN 'community_event'
      ELSE NULL
    END;
    IF v_mod_target IS NULL THEN
      RAISE EXCEPTION 'tipo de contenido no soportado: %', v_target_type USING ERRCODE = '22023';
    END IF;
    -- moderate_set_content_hidden valida admin para 'profile' y registra audit_log propio.
    PERFORM public.moderate_set_content_hidden(v_mod_target, v_target_id, true);
  END IF;

  UPDATE public.reports
     SET status = p_status::public.report_status,
         reviewed_by = v_actor,
         reviewed_at = now(),
         resolution_notes = v_notes
   WHERE id = p_report_id;

  INSERT INTO public.audit_log (
    actor_id,
    action,
    target_type,
    target_id,
    metadata
  ) VALUES (
    v_actor,
    CASE WHEN p_status = 'resolved' THEN 'resolve_report' ELSE 'dismiss_report' END,
    'report',
    p_report_id::text,
    jsonb_build_object(
      'hide_target', (p_status = 'resolved' AND v_hide),
      'target_type', v_target_type::text,
      'target_id', v_target_id::text,
      'notes', v_notes
    )
  );
END;
$function$;

COMMENT ON FUNCTION public.moderate_resolve_report_atomic(uuid, text, boolean, text) IS
  'Cierra un reporte, resuelto o desestimado, y si se pide oculta lo reportado. Es de admin o moderator, nunca sobre contenido propio; lo que ya esta oculto y se reporto por seguridad infantil lo cierra un admin (vicino_guard.lo_decide_un_admin). Lo anota en audit_log.';

-- Cuerpo de 20261221201500, con la regla.
CREATE OR REPLACE FUNCTION public.moderate_dismiss_reports_for_target_atomic(
  p_target_type public.report_target_type,
  p_target_id uuid
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := (SELECT auth.uid());
  v_count integer := 0;
  v_abiertos uuid[];
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'forbidden: requiere sesion' USING ERRCODE = '42501';
  END IF;

  IF NOT (
    public.has_role(v_actor, 'admin'::public.app_role)
    OR public.has_role(v_actor, 'moderator'::public.app_role)
  ) THEN
    RAISE EXCEPTION 'forbidden: requiere admin o moderator' USING ERRCODE = '42501';
  END IF;

  IF p_target_type IS NULL OR p_target_id IS NULL THEN
    RAISE EXCEPTION 'parametros de desestimacion invalidos' USING ERRCODE = '22023';
  END IF;

  IF vicino_guard.contenido_es_de(v_actor, p_target_type::text, p_target_id) THEN
    RAISE EXCEPTION 'forbidden: contenido propio' USING ERRCODE = '42501';
  END IF;

  -- Primero se toman y despues se pregunta: el que entre mientras tanto se queda abierto.
  SELECT array_agg(t.id) INTO v_abiertos
    FROM (SELECT r.id
            FROM public.reports r
           WHERE r.target_type = p_target_type
             AND r.target_id = p_target_id
             AND r.status IN ('pending'::public.report_status, 'reviewed'::public.report_status)
           ORDER BY r.id
             FOR UPDATE) t;

  IF NOT public.has_role(v_actor, 'admin'::public.app_role)
     AND vicino_guard.lo_decide_un_admin(p_target_type::text, p_target_id) THEN
    RAISE EXCEPTION 'forbidden: reportado por seguridad infantil' USING ERRCODE = '42501';
  END IF;

  UPDATE public.reports
     SET status = 'dismissed'::public.report_status,
         reviewed_by = v_actor,
         reviewed_at = now()
   WHERE id = ANY (v_abiertos);

  GET DIAGNOSTICS v_count = ROW_COUNT;

  INSERT INTO public.audit_log (
    actor_id,
    action,
    target_type,
    target_id,
    metadata
  ) VALUES (
    v_actor,
    'dismiss_reports_bulk',
    p_target_type::text,
    p_target_id::text,
    jsonb_build_object('dismissed_count', v_count)
  );

  RETURN v_count;
END;
$function$;

COMMENT ON FUNCTION public.moderate_dismiss_reports_for_target_atomic(public.report_target_type, uuid) IS
  'Desestima todos los reportes abiertos de un contenido y devuelve cuantos eran. Mismas reglas que moderate_resolve_report_atomic. Lo anota en audit_log.';

-- Si algo no cuajo, revienta y se deshace todo.
DO $verify$
DECLARE
  v_firma text;
  v_rol text;
BEGIN
  FOREACH v_firma IN ARRAY ARRAY[
    'public.moderate_resolve_report_atomic(uuid,text,boolean,text)',
    'public.moderate_dismiss_reports_for_target_atomic(public.report_target_type,uuid)'
  ] LOOP
    IF NOT (SELECT p.prosecdef FROM pg_proc p WHERE p.oid = v_firma::regprocedure)
       OR NOT has_function_privilege('authenticated', v_firma, 'EXECUTE')
       OR has_function_privilege('anon', v_firma, 'EXECUTE') THEN
      RAISE EXCEPTION '% no quedo con los permisos que tenia', v_firma;
    END IF;
  END LOOP;

  FOREACH v_rol IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF has_function_privilege(v_rol, 'vicino_guard.lo_decide_un_admin(text,uuid)', 'EXECUTE') THEN
      RAISE EXCEPTION '% puede ejecutar vicino_guard.lo_decide_un_admin', v_rol;
    END IF;
  END LOOP;
END
$verify$;
