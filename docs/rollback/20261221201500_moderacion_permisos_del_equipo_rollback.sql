-- Reversion de 20261221201500_moderacion_permisos_del_equipo.sql
--
-- Devuelve las seis funciones, las dos politicas y los permisos de reports y
-- audit_log a como estaban, quita vicino_guard.contenido_es_de y borra la
-- version del ledger para poder aplicarla de nuevo. No toca filas.
--
-- Si la app publicada ya no anota las verificaciones por su cuenta, volver
-- atras deja esas decisiones sin fila en la bitacora: revierte tambien la app.
--
-- Se corre a mano como postgres, entera: el BEGIN y el COMMIT la hacen una sola
-- transaccion. Se puede correr dos veces.

BEGIN;

SET LOCAL lock_timeout = '5s';

-- Si otra migracion cambio despues una de estas funciones, revertir aqui se
-- llevaria ese cambio.
DO $preflight$
DECLARE
  v record;
  v_cuerpo text;
BEGIN
  FOR v IN
    SELECT * FROM (VALUES
      ('public.moderate_review(uuid,boolean,boolean)',
       '2b2e8c1e3f037f52873906ac2e82adfd', '23f6166b7db2277676b3a798fa96ab54'),
      ('public.moderate_set_content_hidden(text,uuid,boolean)',
       'e60995f9fcc0b936a2b994fb8c1da3bb', 'dea9de6d73e268f671888f1557ab965c'),
      ('public.moderate_resolve_report_atomic(uuid,text,boolean,text)',
       '5e6d1a0c2e045a7615d10e1ab813c94e', '63e20f9afab44781dfc336ec6a3b072f'),
      ('public.moderate_dismiss_reports_for_target_atomic(public.report_target_type,uuid)',
       'ded5bc3c26dd51194a61fd56e00f0805', '8cf094af29b20ea4d05f00048cacdb44'),
      ('public.approve_verification_atomic(uuid,uuid)',
       '343a644cbea85155e43d149eb346ed1d', '44ece18ad6cac4202c060527e85dbd88'),
      ('public.reject_verification_atomic(uuid,text)',
       'a42b81b19c5006db110115d23c8ca827', '7667feb3bab4c2876d85f58f8de63e12'),
      ('vicino_guard.contenido_es_de(uuid,text,uuid)',
       NULL, '125ff74c158b152aa669303a151b6f29')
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

CREATE OR REPLACE FUNCTION public.moderate_review(
  p_review_id uuid,
  p_visible boolean,
  p_clear_reported boolean DEFAULT false
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_actor uuid := (SELECT auth.uid());
BEGIN
  IF v_actor IS NULL OR NOT public.has_role(v_actor, 'admin'::public.app_role) THEN
    RAISE EXCEPTION 'forbidden: requiere admin'
      USING ERRCODE = '42501';
  END IF;

  UPDATE public.reviews
     SET visible = p_visible,
         reportada = CASE WHEN coalesce(p_clear_reported, false) THEN false ELSE reportada END
   WHERE id = p_review_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'review no encontrada: %', p_review_id
      USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.audit_log (
    actor_id,
    action,
    target_type,
    target_id,
    metadata
  ) VALUES (
    v_actor,
    CASE WHEN p_visible THEN 'approve_review' ELSE 'hide_review' END,
    'review',
    p_review_id::text,
    jsonb_build_object('visible', p_visible, 'clear_reported', coalesce(p_clear_reported, false))
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.moderate_set_content_hidden(
  p_target_type text,
  p_target_id uuid,
  p_hidden boolean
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
  v_action text;
  v_audit_target_type text;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'forbidden: requiere sesion' USING ERRCODE = '42501';
  END IF;

  v_is_admin := public.has_role(v_actor, 'admin'::app_role);
  v_is_mod   := public.has_role(v_actor, 'moderator'::app_role);

  IF p_target_type = 'profile' THEN
    IF NOT v_is_admin THEN
      RAISE EXCEPTION 'forbidden: suspender usuarios requiere admin' USING ERRCODE = '42501';
    END IF;
    UPDATE public.profiles SET is_hidden = p_hidden WHERE id = p_target_id;
    v_action := CASE WHEN p_hidden THEN 'suspend_user' ELSE 'unsuspend_user' END;
    v_audit_target_type := 'user';
  ELSE
    IF NOT (v_is_admin OR v_is_mod) THEN
      RAISE EXCEPTION 'forbidden: requiere admin o moderator' USING ERRCODE = '42501';
    END IF;

    IF p_target_type = 'product' THEN
      UPDATE public.products_services SET is_hidden = p_hidden WHERE id = p_target_id;
      v_action := CASE WHEN p_hidden THEN 'hide_listing' ELSE 'unhide_listing' END;
      v_audit_target_type := 'listing';
    ELSIF p_target_type = 'review' THEN
      UPDATE public.reviews SET is_hidden = p_hidden WHERE id = p_target_id;
      v_action := CASE WHEN p_hidden THEN 'hide_review' ELSE 'unhide_review' END;
      v_audit_target_type := 'review';
    ELSIF p_target_type = 'message' THEN
      UPDATE public.messages SET is_hidden = p_hidden WHERE id = p_target_id;
      v_action := CASE WHEN p_hidden THEN 'hide_message' ELSE 'unhide_message' END;
      v_audit_target_type := 'message';
    ELSIF p_target_type = 'community_post' THEN
      UPDATE public.community_posts SET is_hidden = p_hidden WHERE id = p_target_id;
      v_action := CASE WHEN p_hidden THEN 'hide_community_post' ELSE 'unhide_community_post' END;
      v_audit_target_type := 'community_post';
    ELSE
      RAISE EXCEPTION 'target_type invalido: %', p_target_type USING ERRCODE = '22023';
    END IF;
  END IF;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'target no encontrado: % %', p_target_type, p_target_id USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.audit_log (
    actor_id,
    action,
    target_type,
    target_id,
    metadata
  ) VALUES (
    v_actor,
    v_action,
    v_audit_target_type,
    p_target_id::text,
    jsonb_build_object('hidden', p_hidden)
  );
END;
$function$;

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

  IF p_status = 'resolved' AND v_hide THEN
    v_mod_target := CASE v_target_type::text
      WHEN 'listing' THEN 'product'
      WHEN 'user' THEN 'profile'
      WHEN 'review' THEN 'review'
      WHEN 'message' THEN 'message'
      WHEN 'community_post' THEN 'community_post'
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

create or replace function public.approve_verification_atomic(
  p_verification_id uuid,
  p_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
DECLARE
  v_caller     UUID := auth.uid();
  v_owner      UUID;
  v_ver_found  INTEGER := 0;
  v_has_trust  BOOLEAN := FALSE;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'No autenticado' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = v_caller
      AND role IN ('admin'::app_role, 'moderator'::app_role)
  ) THEN
    RAISE EXCEPTION 'Solo admin o moderator puede aprobar verificaciones'
      USING ERRCODE = '42501';
  END IF;

  -- El dueno sale de la fila, no del parametro.
  SELECT user_id INTO v_owner
    FROM public.seller_verification
   WHERE id = p_verification_id;

  IF v_owner IS NULL THEN
    RAISE EXCEPTION 'Verificacion no encontrada para id %', p_verification_id
      USING ERRCODE = 'P0002';
  END IF;

  IF p_user_id IS DISTINCT FROM v_owner THEN
    RAISE EXCEPTION 'La verificacion % no pertenece al usuario %', p_verification_id, p_user_id
      USING ERRCODE = '22023';
  END IF;

  UPDATE public.seller_verification
     SET status      = 'approved'::verification_status,
         reviewed_at = NOW()
   WHERE id = p_verification_id;

  GET DIAGNOSTICS v_ver_found = ROW_COUNT;
  IF v_ver_found = 0 THEN
    RAISE EXCEPTION 'Verificacion no encontrada para id %', p_verification_id
      USING ERRCODE = 'P0002';
  END IF;

  -- LOS 30 PUNTOS, UNA SOLA VEZ. El CASE sobre is_verified es todo el arreglo
  -- del fallo 1: sin el, el ciclo aprobar -> volver a pending -> aprobar
  -- sumaba 30 en cada vuelta. La insignia y la fecha si se reescriben siempre,
  -- que es idempotente y deja verified_at diciendo cuando se gano la vigente.
  UPDATE public.profiles
     SET is_verified  = TRUE,
         verified_at  = NOW(),
         trust_points = COALESCE(trust_points, 0)
                        + CASE WHEN COALESCE(is_verified, FALSE) THEN 0 ELSE 30 END
   WHERE id = v_owner;

  SELECT EXISTS(
    SELECT 1 FROM public.trust_level_verification WHERE user_id = v_owner
  ) INTO v_has_trust;

  IF v_has_trust THEN
    UPDATE public.trust_level_verification
       SET id_verified           = TRUE,
           selfie_verified       = TRUE,
           selfie_match_verified = TRUE,
           current_level         = 'verificado'::trust_level,
           level_1_completed_at  = NOW()
     WHERE user_id = v_owner;
  ELSE
    INSERT INTO public.trust_level_verification (
      user_id, id_verified, selfie_verified, selfie_match_verified,
      current_level, level_1_completed_at
    ) VALUES (
      v_owner, TRUE, TRUE, TRUE, 'verificado'::trust_level, NOW()
    );
  END IF;

  RETURN jsonb_build_object('ok', true, 'verification_id', p_verification_id, 'user_id', v_owner);
END;
$function$;

comment on function public.approve_verification_atomic(uuid, uuid) is
  'Aprobacion atomica de una verificacion. Valida admin o moderator contra user_roles, deriva el dueno de la FILA y reparte insignia, nivel y 30 puntos. Los 30 puntos se suman SOLO si el perfil no estaba ya verificado: sin eso, el ciclo aprobar -> volver a pending -> aprobar (que el vendedor puede provocar desde su pantalla) regalaba 30 en cada vuelta.';

create or replace function public.reject_verification_atomic(
  p_verification_id uuid,
  p_note text
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
DECLARE
  v_caller          uuid := auth.uid();
  v_owner           uuid;
  v_estado_anterior verification_status;
  v_nota            text := nullif(btrim(coalesce(p_note, '')), '');
  v_retirada        boolean := false;
  v_otra_aprobada   boolean;
  v_filas           integer := 0;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'No autenticado' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = v_caller
      AND role IN ('admin'::app_role, 'moderator'::app_role)
  ) THEN
    RAISE EXCEPTION 'Solo admin o moderator puede rechazar verificaciones'
      USING ERRCODE = '42501';
  END IF;

  SELECT user_id, status
    INTO v_owner, v_estado_anterior
    FROM public.seller_verification
   WHERE id = p_verification_id
     FOR UPDATE;

  IF v_owner IS NULL THEN
    RAISE EXCEPTION 'Verificacion no encontrada para id %', p_verification_id
      USING ERRCODE = 'P0002';
  END IF;

  -- Se calcula ANTES del UPDATE, porque despues el trigger ya habra cambiado
  -- el mundo que esta condicion describe.
  IF v_estado_anterior = 'approved'::verification_status THEN
    SELECT EXISTS (
      SELECT 1 FROM public.seller_verification
       WHERE user_id = v_owner
         AND id <> p_verification_id
         AND status = 'approved'::verification_status
    ) INTO v_otra_aprobada;
    v_retirada := NOT v_otra_aprobada;
  END IF;

  -- Este UPDATE dispara sincronizar_insignia_de_verificacion_trg, que es quien
  -- retira insignia, puntos y nivel si toca.
  UPDATE public.seller_verification
     SET status        = 'rejected'::verification_status,
         reviewed_at   = NOW(),
         reviewer_note = v_nota
   WHERE id = p_verification_id;

  GET DIAGNOSTICS v_filas = ROW_COUNT;
  IF v_filas = 0 THEN
    RAISE EXCEPTION 'Verificacion no encontrada para id %', p_verification_id
      USING ERRCODE = 'P0002';
  END IF;

  RETURN jsonb_build_object(
    'ok',                true,
    'verification_id',   p_verification_id,
    'user_id',           v_owner,
    -- ::text explicito: un enum no tiene conversion directa a json y dejarlo
    -- al azar del motor es lo que convierte esta linea en un error de tipos
    -- el dia que alguien anada un valor al enum.
    'estado_anterior',   v_estado_anterior::text,
    'insignia_retirada', v_retirada
  );
END;
$function$;

comment on function public.reject_verification_atomic(uuid, text) is
  'Rechazo atomico de una verificacion. Existe porque authenticated NO tiene GRANT de UPDATE sobre reviewed_at ni reviewer_note (20260826301000), asi que el UPDATE directo del panel moria con 42501. Valida admin o moderator contra user_roles y deriva el dueno de la fila. La retirada de insignia, puntos y nivel la hace el trigger sincronizar_insignia_de_verificacion_trg (20260916190000), no esta funcion: hacerlo en los dos sitios restaria 60 por un solo rechazo.';

DROP FUNCTION IF EXISTS vicino_guard.contenido_es_de(uuid, text, uuid);

GRANT UPDATE ON public.reports TO anon, authenticated;

ALTER POLICY "users_can_create_reports" ON public.reports
  WITH CHECK ((select auth.uid()) = reporter_id);

ALTER POLICY "admins_insert_audit" ON public.audit_log
  WITH CHECK (has_role((select auth.uid()), 'admin'));

-- Primero fuera los permisos por columna; si no, se quedarian junto al de tabla.
REVOKE INSERT ON public.audit_log FROM authenticated;
GRANT INSERT ON public.audit_log TO anon, authenticated;

DO $ledger$
BEGIN
  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    EXECUTE $q$DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261221201500'$q$;
  END IF;
END
$ledger$;

COMMIT;
