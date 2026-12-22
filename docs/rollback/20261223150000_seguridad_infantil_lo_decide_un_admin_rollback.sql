-- Reversion de 20261223150000_seguridad_infantil_lo_decide_un_admin.sql
--
-- Devuelve las dos funciones que cierran reportes a como estaban, quita sus comentarios y la
-- funcion nueva, y borra la version del registro. No toca filas: lo cerrado sigue cerrado. La
-- app no necesita esta reversion para funcionar.
--
-- Se corre a mano como postgres, entera: el BEGIN y el COMMIT la hacen una sola transaccion.
-- Se puede correr dos veces.

BEGIN;

SET LOCAL lock_timeout = '5s';

-- Si otra migracion cambio despues una de estas funciones, revertir aqui se llevaria ese cambio.
DO $preflight$
DECLARE
  v record;
  v_cuerpo text;
BEGIN
  FOR v IN
    SELECT * FROM (VALUES
      ('public.moderate_resolve_report_atomic(uuid,text,boolean,text)',
       '2c1c74d046dbd5c139e2377102192d06', 'c8a49940e3ac4772e764411cab6a2df7'),
      ('public.moderate_dismiss_reports_for_target_atomic(public.report_target_type,uuid)',
       '8cf094af29b20ea4d05f00048cacdb44', 'dae47060657e7b6789252964db15c42c')
    ) AS t (firma, anterior, de_la_migracion)
  LOOP
    SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_cuerpo
      FROM pg_proc p
     WHERE p.oid = to_regprocedure(v.firma);
    IF v_cuerpo IS DISTINCT FROM v.anterior AND v_cuerpo IS DISTINCT FROM v.de_la_migracion THEN
      RAISE EXCEPTION '% cambio despues de esta migracion (%): revierte antes la que la cambio',
        v.firma, coalesce(v_cuerpo, 'no existe');
    END IF;
  END LOOP;
END
$preflight$;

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

COMMENT ON FUNCTION public.moderate_resolve_report_atomic(uuid, text, boolean, text) IS NULL;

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

  UPDATE public.reports
     SET status = 'dismissed'::public.report_status,
         reviewed_by = v_actor,
         reviewed_at = now()
   WHERE target_type = p_target_type
     AND target_id = p_target_id
     AND status IN ('pending'::public.report_status, 'reviewed'::public.report_status);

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

COMMENT ON FUNCTION public.moderate_dismiss_reports_for_target_atomic(public.report_target_type, uuid) IS NULL;

DROP FUNCTION IF EXISTS vicino_guard.lo_decide_un_admin(text, uuid);

DELETE FROM supabase_migrations.schema_migrations
 WHERE version = '20261223150000';

COMMIT;
