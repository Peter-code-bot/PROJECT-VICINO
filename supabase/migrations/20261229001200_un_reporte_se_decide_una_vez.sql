-- Moderación: un reporte se decide una sola vez, aunque dos personas del equipo lo tengan abierto.
--
--   moderate_resolve_report_atomic
--       Si el reporte ya se cerró, no cambia nada y contesta PT409. Antes de ocultar, no después.
--   moderate_restore_report_atomic(reporte, desestimar)
--       Devuelve a la vista lo reportado y, si se pide, desestima el reporte: las dos cosas o ninguna. También contesta
--       PT409 si ya se cerró. Las cuentas no: restaurarlas pide la clave.
--
-- Qué NO cambia: quién puede ocultar, restaurar o cerrar, lo que se anota en audit_log, ni ninguna fila.
--
-- ORDEN CON LA WEB: primero esta migración y después la web. La web anterior funciona con ella: a la segunda persona le
-- dice que no se pudo. En la web nueva sin esta migración fallan «Restaurar…» y «Desestimar y restaurar»; lo demás del
-- panel sigue igual que hoy.
-- Se puede repetir. Sin BEGIN/COMMIT: la transacción la pone quien la aplica.
-- Reversión: docs/rollback/20261229001200_un_reporte_se_decide_una_vez_rollback.sql
-- Prueba: scripts/test-reportes-otra-vez-sql.ts

SET LOCAL lock_timeout = '5s';

-- FRENO. La que cambia es la conocida, vigente o de este archivo, y la nueva no está o es esta misma.
DO $freno$
DECLARE
  v record;
  v_md5 text;
BEGIN
  FOR v IN
    SELECT * FROM (VALUES
      ('public.moderate_resolve_report_atomic(uuid,text,boolean,text)', 'c8a49940e3ac4772e764411cab6a2df7', 'd8c2d9b991eed05c17d244cbb2b6e359'),
      ('public.moderate_restore_report_atomic(uuid,boolean)', NULL, '0c01944c31a3ff0833f0915eb6d1ea5e')
    ) AS t (firma, vigente, nueva)
  LOOP
    v_md5 := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure(v.firma));
    IF v_md5 IS DISTINCT FROM v.vigente AND v_md5 IS DISTINCT FROM v.nueva THEN
      RAISE EXCEPTION 'FRENO: % no es la conocida (md5 %). No se aplica nada.', v.firma, coalesce(v_md5, 'no existe');
    END IF;
  END LOOP;
END
$freno$;

-- Cuerpo de 20261223150000, con la condición sobre el estado.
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
  v_estado public.report_status;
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

  SELECT target_type, target_id, status
    INTO v_target_type, v_target_id, v_estado
    FROM public.reports
   WHERE id = p_report_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'reporte no encontrado' USING ERRCODE = 'P0002';
  END IF;

  -- Con la fila tomada: quien llega a la vez espera y lee lo que ya se decidió. PostgREST lo contesta como un 409.
  IF v_estado NOT IN ('pending'::public.report_status, 'reviewed'::public.report_status) THEN
    RAISE EXCEPTION 'reporte ya decidido' USING ERRCODE = 'PT409';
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
  'Cierra un reporte, resuelto o desestimado, y si se pide oculta lo reportado. Es de admin o moderator, nunca sobre contenido propio; lo que ya esta oculto y se reporto por seguridad infantil lo cierra un admin (vicino_guard.lo_decide_un_admin). Uno ya cerrado no se vuelve a decidir (PT409). Lo anota en audit_log.';

CREATE OR REPLACE FUNCTION public.moderate_restore_report_atomic(p_report_id uuid, p_dismiss boolean DEFAULT false)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_actor uuid := (SELECT auth.uid());
  v_reporte record;
BEGIN
  IF v_actor IS NULL
     OR NOT (public.has_role(v_actor, 'admin'::public.app_role) OR public.has_role(v_actor, 'moderator'::public.app_role)) THEN
    RAISE EXCEPTION 'forbidden: requiere admin o moderator' USING ERRCODE = '42501';
  END IF;

  SELECT r.target_type::text AS tipo, r.target_id, r.status::text AS estado
    INTO v_reporte
    FROM public.reports r
   WHERE r.id = p_report_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'reporte no encontrado' USING ERRCODE = 'P0002';
  END IF;
  IF v_reporte.estado NOT IN ('pending', 'reviewed') THEN
    RAISE EXCEPTION 'reporte ya decidido' USING ERRCODE = 'PT409';
  END IF;
  -- Una cuenta se restaura aparte: pide la clave de seguridad.
  IF v_reporte.tipo = 'user' THEN
    RAISE EXCEPTION 'tipo de contenido no soportado: user' USING ERRCODE = '22023';
  END IF;

  -- Las dos revisan lo demás (contenido propio, seguridad infantil) y lo anotan en audit_log.
  PERFORM public.moderate_set_content_hidden(
    CASE v_reporte.tipo WHEN 'listing' THEN 'product' ELSE v_reporte.tipo END, v_reporte.target_id, false);
  IF p_dismiss THEN
    PERFORM public.moderate_resolve_report_atomic(p_report_id, 'dismissed', false, NULL);
  END IF;
END;
$function$;

COMMENT ON FUNCTION public.moderate_restore_report_atomic(uuid, boolean) IS
  'Devuelve a la vista lo que señala un reporte abierto y, con p_dismiss, lo desestima: las dos cosas o ninguna. Si el reporte ya se cerró no cambia nada (PT409). Es de admin o moderator, con las reglas de moderate_set_content_hidden y moderate_resolve_report_atomic. No restaura cuentas.';

REVOKE ALL ON FUNCTION public.moderate_resolve_report_atomic(uuid, text, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.moderate_resolve_report_atomic(uuid, text, boolean, text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.moderate_restore_report_atomic(uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.moderate_restore_report_atomic(uuid, boolean) TO authenticated, service_role;

DO $verifica$
DECLARE
  v record;
BEGIN
  FOR v IN
    SELECT * FROM (VALUES
      ('public.moderate_resolve_report_atomic(uuid,text,boolean,text)', 'd8c2d9b991eed05c17d244cbb2b6e359'),
      ('public.moderate_restore_report_atomic(uuid,boolean)', '0c01944c31a3ff0833f0915eb6d1ea5e')
    ) AS t (firma, nueva)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                    WHERE p.oid = v.firma::regprocedure AND p.prosecdef AND md5(replace(p.prosrc, chr(13), '')) = v.nueva)
       OR has_function_privilege('anon', v.firma, 'EXECUTE')
       OR NOT has_function_privilege('authenticated', v.firma, 'EXECUTE') THEN
      RAISE EXCEPTION '% no quedó como debe', v.firma;
    END IF;
  END LOOP;
END
$verifica$;

NOTIFY pgrst, 'reload schema';
