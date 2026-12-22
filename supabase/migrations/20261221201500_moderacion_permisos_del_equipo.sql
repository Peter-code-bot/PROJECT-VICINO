-- Permisos del equipo de moderacion: que decide cada rol y que queda anotado.
--
-- Cinco reglas. Van en la base para que valgan igual desde el panel y desde la
-- API:
--
--   1. Un reporte solo cambia por las RPC del panel, que lo dejan anotado.
--   2. Un mensaje lo reporta quien participa en esa conversacion. Es lo que ya
--      pide /api/reports, que busca el mensaje con la sesion de la persona.
--   3. Una verificacion la decide un admin, como en el panel, y la propia
--      funcion anota quien la decidio.
--   4. En la bitacora, cada admin anota a su nombre; el id y la fecha los pone
--      la base.
--   5. Nadie modera contenido propio: lo hace otra persona del equipo. En
--      verificaciones esta regla ya existia (20260927110000).
--
-- Que cambia:
--   - Seis funciones, con la misma firma, los mismos permisos y la misma
--     respuesta: moderate_review, moderate_set_content_hidden,
--     moderate_resolve_report_atomic, moderate_dismiss_reports_for_target_atomic,
--     approve_verification_atomic y reject_verification_atomic.
--   - Una funcion nueva, vicino_guard.contenido_es_de, que solo llaman ellas.
--   - Las politicas de INSERT de reports y de audit_log.
--   - El UPDATE de reports y el INSERT de audit_log: el primero se retira a las
--     sesiones y el segundo queda columna por columna.
--
-- Que NO cambia: quien lee reports, messages o audit_log, los disparadores,
-- service_role ni ninguna fila. La politica admins_update_reports se queda, pero
-- sin el permiso de UPDATE no abre nada.
--
-- Quien escribe en estas dos tablas, revisado el 21-dic-2026 en apps/,
-- packages/, scripts/ y supabase/functions: nadie actualiza reports con la
-- sesion de una persona; en audit_log solo anotan con ella el panel
-- (notify_authority) y la clave de seguridad, a nombre de quien entro y sin
-- mandar id ni fecha.
--
-- Orden con la app: esta migracion va antes. La app anterior tambien anota las
-- verificaciones, asi que hasta publicar la nueva cada decision sale dos veces
-- en la bitacora; en el orden contrario no saldria ninguna.
--
-- OBLIGACION. Un tipo de contenido nuevo que se pueda reportar necesita su regla
-- en la politica users_can_create_reports y su rama en
-- vicino_guard.contenido_es_de; sin ellas, reportarlo da 42501 y las RPC lo
-- rechazan con 22023. Y una columna nueva de audit_log que escriba la app
-- necesita, en la misma migracion, GRANT INSERT (columna) ON public.audit_log
-- TO authenticated.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica.
-- Reversion: docs/rollback/20261221201500_moderacion_permisos_del_equipo_rollback.sql
-- Prueba: scripts/test-moderacion-permisos-del-equipo-sql.ts
-- Idempotente.

SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 0. Las funciones que se reemplazan son las que esta migracion conoce
-- ---------------------------------------------------------------------------
DO $preflight$
DECLARE
  v record;
  v_cuerpo text;
BEGIN
  -- md5 del cuerpo sin retornos de carro: el vigente y el que deja este archivo.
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

-- ---------------------------------------------------------------------------
-- 1. De quien es un contenido. Admite los nombres de las RPC y los de reports
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION vicino_guard.contenido_es_de(p_persona uuid, p_tipo text, p_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $function$
BEGIN
  CASE p_tipo
    WHEN 'product', 'listing' THEN
      RETURN EXISTS (SELECT 1 FROM public.products_services x
                      WHERE x.id = p_id AND x.creador_id = p_persona);
    WHEN 'review' THEN
      -- De quien la escribio y de quien la recibio: las dos partes tienen interes.
      RETURN EXISTS (SELECT 1 FROM public.reviews x
                      WHERE x.id = p_id AND p_persona IN (x.reviewer_id, x.reviewed_id));
    WHEN 'message' THEN
      RETURN EXISTS (SELECT 1 FROM public.messages x
                      WHERE x.id = p_id AND x.autor_id = p_persona);
    WHEN 'community_post' THEN
      RETURN EXISTS (SELECT 1 FROM public.community_posts x
                      WHERE x.id = p_id AND x.author_id = p_persona);
    WHEN 'profile', 'user' THEN
      RETURN coalesce(p_id = p_persona, false);
    ELSE
      RAISE EXCEPTION 'target_type invalido: %', p_tipo USING ERRCODE = '22023';
  END CASE;
END;
$function$;

REVOKE ALL ON FUNCTION vicino_guard.contenido_es_de(uuid, text, uuid)
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION vicino_guard.contenido_es_de(uuid, text, uuid) IS
  'true si el contenido es de esa persona: anuncio, resena que escribio o recibio, mensaje, publicacion de comunidad o su propia cuenta. La llaman las RPC de moderacion para que nadie modere lo suyo; ninguna sesion la puede ejecutar. Un tipo sin rama da 22023: un tipo moderable nuevo se anade aqui.';

-- ---------------------------------------------------------------------------
-- 2. Moderacion: el rol primero, despues que no sea propio, y al final el cambio
-- ---------------------------------------------------------------------------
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

  IF vicino_guard.contenido_es_de(v_actor, 'review', p_review_id) THEN
    RAISE EXCEPTION 'forbidden: contenido propio' USING ERRCODE = '42501';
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
  ELSIF NOT (v_is_admin OR v_is_mod) THEN
    RAISE EXCEPTION 'forbidden: requiere admin o moderator' USING ERRCODE = '42501';
  END IF;

  IF vicino_guard.contenido_es_de(v_actor, p_target_type, p_target_id) THEN
    RAISE EXCEPTION 'forbidden: contenido propio' USING ERRCODE = '42501';
  END IF;

  IF p_target_type = 'profile' THEN
    UPDATE public.profiles SET is_hidden = p_hidden WHERE id = p_target_id;
    v_action := CASE WHEN p_hidden THEN 'suspend_user' ELSE 'unsuspend_user' END;
    v_audit_target_type := 'user';
  ELSIF p_target_type = 'product' THEN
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

-- ---------------------------------------------------------------------------
-- 3. Verificaciones: decide un admin y la funcion lo anota
-- ---------------------------------------------------------------------------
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
      AND role = 'admin'::app_role
  ) THEN
    RAISE EXCEPTION 'Solo un admin puede aprobar verificaciones'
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

  -- Se anota aqui, en la misma transaccion que la decision.
  INSERT INTO public.audit_log (actor_id, action, target_type, target_id, metadata)
  VALUES (v_caller, 'approve_verification', 'verification', p_verification_id::text,
          jsonb_build_object('userId', v_owner));

  RETURN jsonb_build_object('ok', true, 'verification_id', p_verification_id, 'user_id', v_owner);
END;
$function$;

comment on function public.approve_verification_atomic(uuid, uuid) is
  'Aprobacion atomica de una verificacion. Solo la ejecuta un admin (user_roles) y la decision queda en audit_log con su autor. Deriva el dueno de la FILA y reparte insignia, nivel y 30 puntos. Los 30 puntos se suman SOLO si el perfil no estaba ya verificado: sin eso, el ciclo aprobar -> volver a pending -> aprobar (que el vendedor puede provocar desde su pantalla) regalaba 30 en cada vuelta.';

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
      AND role = 'admin'::app_role
  ) THEN
    RAISE EXCEPTION 'Solo un admin puede rechazar verificaciones'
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

  -- Se anota aqui, en la misma transaccion que la decision.
  INSERT INTO public.audit_log (actor_id, action, target_type, target_id, metadata)
  VALUES (v_caller, 'reject_verification', 'verification', p_verification_id::text,
          jsonb_build_object('note', v_nota));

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
  'Rechazo atomico de una verificacion. Existe porque authenticated NO tiene GRANT de UPDATE sobre reviewed_at ni reviewer_note (20260826301000), asi que el UPDATE directo del panel moria con 42501. Solo la ejecuta un admin (user_roles) y la decision queda en audit_log con su autor. Deriva el dueno de la fila. La retirada de insignia, puntos y nivel la hace el trigger sincronizar_insignia_de_verificacion_trg (20260916190000), no esta funcion: hacerlo en los dos sitios restaria 60 por un solo rechazo.';

-- ---------------------------------------------------------------------------
-- 4. Tablas: un reporte cambia por las RPC y la bitacora se firma con nombre propio
-- ---------------------------------------------------------------------------
REVOKE UPDATE ON public.reports FROM PUBLIC, anon, authenticated;

-- Cada tipo que se puede reportar tiene aqui su regla; uno sin regla no entra.
ALTER POLICY "users_can_create_reports" ON public.reports
  WITH CHECK (
    (select auth.uid()) = reporter_id
    AND (
      target_type IN ('listing', 'user', 'review', 'community_post')
      OR (
        target_type = 'message'
        AND EXISTS (
          SELECT 1
            FROM public.messages m
            JOIN public.chats c ON c.id = m.chat_id
           WHERE m.id = reports.target_id
             AND (select auth.uid()) IN (c.comprador_id, c.vendedor_id)
        )
      )
    )
  );

ALTER POLICY "admins_insert_audit" ON public.audit_log
  WITH CHECK (
    public.has_role((select auth.uid()), 'admin'::public.app_role)
    AND actor_id = (select auth.uid())
  );

REVOKE INSERT ON public.audit_log FROM PUBLIC, anon, authenticated;
GRANT INSERT (actor_id, action, target_type, target_id, metadata)
  ON public.audit_log TO authenticated;

-- ---------------------------------------------------------------------------
-- 5. Comprobar que sirvio. Si algo no cuajo, revienta y se deshace todo
-- ---------------------------------------------------------------------------
DO $verify$
DECLARE
  -- En orden alfabetico, como las devuelve la consulta de abajo.
  v_de_la_app constant text[] :=
    ARRAY['action', 'actor_id', 'metadata', 'target_id', 'target_type'];
  v record;
  v_rol text;
  v_puede text[];
  v_sin_valor text;
BEGIN
  FOR v IN
    SELECT p.oid, p.oid::regprocedure::text AS firma, p.prosecdef
      FROM pg_proc p
     WHERE p.oid = ANY (ARRAY[
       'public.moderate_review(uuid,boolean,boolean)'::regprocedure,
       'public.moderate_set_content_hidden(text,uuid,boolean)'::regprocedure,
       'public.moderate_resolve_report_atomic(uuid,text,boolean,text)'::regprocedure,
       'public.moderate_dismiss_reports_for_target_atomic(public.report_target_type,uuid)'::regprocedure,
       'public.approve_verification_atomic(uuid,uuid)'::regprocedure,
       'public.reject_verification_atomic(uuid,text)'::regprocedure
     ]::oid[])
  LOOP
    IF NOT v.prosecdef
       OR NOT has_function_privilege('authenticated', v.oid, 'EXECUTE')
       OR has_function_privilege('anon', v.oid, 'EXECUTE') THEN
      RAISE EXCEPTION '% no quedo con los permisos que tenia', v.firma;
    END IF;
  END LOOP;

  FOREACH v_rol IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF has_function_privilege(v_rol, 'vicino_guard.contenido_es_de(uuid,text,uuid)', 'EXECUTE') THEN
      RAISE EXCEPTION '% puede ejecutar vicino_guard.contenido_es_de', v_rol;
    END IF;
  END LOOP;

  -- has_any_column_privilege ve el permiso efectivo: de tabla, de columna, de
  -- PUBLIC, heredado de otro rol o dado por alguien que no es el dueno.
  FOREACH v_rol IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF has_any_column_privilege(v_rol, 'public.reports', 'UPDATE') THEN
      RAISE EXCEPTION '% conserva UPDATE en reports', v_rol;
    END IF;
  END LOOP;
  IF has_any_column_privilege('anon', 'public.audit_log', 'INSERT') THEN
    RAISE EXCEPTION 'anon conserva INSERT en audit_log';
  END IF;

  SELECT coalesce(array_agg(a.attname::text ORDER BY a.attname::text COLLATE "C"), '{}')
    INTO v_puede
    FROM pg_attribute a
   WHERE a.attrelid = 'public.audit_log'::regclass
     AND a.attnum > 0
     AND NOT a.attisdropped
     AND has_column_privilege('authenticated', a.attrelid, a.attnum, 'INSERT');
  IF v_puede IS DISTINCT FROM v_de_la_app THEN
    RAISE EXCEPTION 'authenticated tenia que quedar con INSERT en % de audit_log y quedo con %',
      v_de_la_app, v_puede;
  END IF;

  -- Con solo esas columnas la fila tiene que entrar: lo demas que sea
  -- obligatorio necesita un valor por defecto.
  SELECT string_agg(a.attname::text, ', ' ORDER BY a.attnum)
    INTO v_sin_valor
    FROM pg_attribute a
   WHERE a.attrelid = 'public.audit_log'::regclass
     AND a.attnum > 0
     AND NOT a.attisdropped
     AND a.attnotnull
     AND NOT a.atthasdef
     AND a.attidentity = ''
     AND a.attname::text <> ALL (v_de_la_app);
  IF v_sin_valor IS NOT NULL THEN
    RAISE EXCEPTION 'audit_log pide un valor que la app no puede mandar: %', v_sin_valor;
  END IF;

  -- La politica de reports mira messages y chats con la sesion de la persona:
  -- sin leer esas columnas nadie podria reportar un mensaje.
  IF NOT (has_column_privilege('authenticated', 'public.messages', 'id', 'SELECT')
          AND has_column_privilege('authenticated', 'public.messages', 'chat_id', 'SELECT')
          AND has_column_privilege('authenticated', 'public.chats', 'id', 'SELECT')
          AND has_column_privilege('authenticated', 'public.chats', 'comprador_id', 'SELECT')
          AND has_column_privilege('authenticated', 'public.chats', 'vendedor_id', 'SELECT')) THEN
    RAISE EXCEPTION 'authenticated no puede leer messages o chats: nadie podria reportar un mensaje';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_class
              WHERE oid IN ('public.reports'::regclass, 'public.audit_log'::regclass)
                AND NOT relrowsecurity) THEN
    RAISE EXCEPTION 'reports o audit_log estan sin RLS';
  END IF;
END
$verify$;
