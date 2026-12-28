-- Reversión de 20261229001200_un_reporte_se_decide_una_vez.sql.
-- Antes, la web que restaura con moderate_restore_report_atomic: sin ella fallan «Restaurar…» y «Desestimar y restaurar».
-- No toca filas: lo decidido sigue decidido.
-- Se corre entera, a mano, como postgres. Se puede correr dos veces.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v_md5 text := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
                  WHERE p.oid = to_regprocedure('public.moderate_resolve_report_atomic(uuid,text,boolean,text)'));
BEGIN
  IF v_md5 IS NULL OR v_md5 NOT IN ('c8a49940e3ac4772e764411cab6a2df7', 'd8c2d9b991eed05c17d244cbb2b6e359') THEN
    RAISE EXCEPTION 'FRENO: moderate_resolve_report_atomic cambió después (md5 %). Revierte antes la que la cambió.',
      coalesce(v_md5, 'no existe');
  END IF;
END
$freno$;

DROP FUNCTION IF EXISTS public.moderate_restore_report_atomic(uuid, boolean);

-- El cuerpo y el comentario de 20261223150000.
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

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261229001200';
NOTIFY pgrst, 'reload schema';

COMMIT;
