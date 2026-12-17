-- Hardening de permisos admin/moderador, RLS minimo para moderadores en chats,
-- bitacora atomica en audit_log y proteccion contra baja del ultimo admin.
--
-- Plan: PLAN-20261215-auditoria-permisos-admin (Lote R1).
-- Hallazgos cerrados en capa SQL: SEC-ADM-03, SEC-ADM-04, SEC-ADM-05, SEC-ADM-07.
-- Sin BEGIN/COMMIT propios: scripts/apply-migration.mjs envuelve el archivo en
-- una transaccion junto con su fila del ledger.
-- Reversion: docs/rollback/20261215200000_permisos_admin_moderador_y_bitacora_rollback.sql
-- Idempotente.

SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 0. Preflight
-- ---------------------------------------------------------------------------
DO $preflight$
BEGIN
  IF to_regclass('public.audit_log') IS NULL THEN
    RAISE EXCEPTION 'falta public.audit_log' USING ERRCODE = '42P01';
  END IF;
  IF to_regclass('public.reports') IS NULL OR to_regclass('public.messages') IS NULL OR to_regclass('public.reviews') IS NULL THEN
    RAISE EXCEPTION 'faltan tablas base de moderacion, resenas o mensajes' USING ERRCODE = '42P01';
  END IF;
  IF to_regclass('public.community_invites') IS NULL OR to_regclass('public.community_events') IS NULL THEN
    RAISE EXCEPTION 'faltan tablas de 20261214120000 para delete_user_data' USING ERRCODE = '42P01';
  END IF;
  IF to_regprocedure('public.comunidad_traspasa_mando(uuid, uuid)') IS NULL THEN
    RAISE EXCEPTION 'falta public.comunidad_traspasa_mando(uuid, uuid)' USING ERRCODE = '42883';
  END IF;
END
$preflight$;

-- ---------------------------------------------------------------------------
-- 1. Indice parcial en audit_log para freno persistente de clave de seguridad
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_audit_log_security_key_failed
  ON public.audit_log (actor_id, created_at DESC)
  WHERE action = 'admin_security_key_failed';

-- ---------------------------------------------------------------------------
-- 2. admin_set_user_role_secure: guardia de ultimo admin + audit_log atomico
--    OJO: no mencionar el nombre de la funcion de verificacion de sesion aqui
--    ni en comentarios internos porque test-roles-sin-atajos.ts vigila su ausencia.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_set_user_role_secure(
  p_actor_id uuid,
  p_user_id uuid,
  p_role public.app_role,
  p_grant boolean
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_filas integer := 0;
BEGIN
  IF coalesce((SELECT auth.role()), '') <> 'service_role' THEN
    RAISE EXCEPTION 'forbidden: requiere canal de servidor' USING ERRCODE = '42501';
  END IF;
  IF p_actor_id IS NULL OR p_user_id IS NULL OR p_grant IS NULL
     OR p_role IS NULL OR p_role::text NOT IN ('admin', 'moderator') THEN
    RAISE EXCEPTION 'datos de cambio de rol inválidos' USING ERRCODE = '22023';
  END IF;

  -- Orden estable para evitar carreras entre acciones de dos administradores.
  PERFORM id FROM public.profiles
    WHERE id IN (p_actor_id, p_user_id) ORDER BY id FOR UPDATE;

  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = p_actor_id AND role = 'admin'::public.app_role
  ) THEN
    RAISE EXCEPTION 'forbidden: solo un admin puede repartir roles' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_user_id) THEN
    RAISE EXCEPTION 'usuario no encontrado' USING ERRCODE = '22023';
  END IF;

  IF p_role = 'admin'::public.app_role THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('vicino:user_roles:admin', 0));
  END IF;

  IF p_grant THEN
    INSERT INTO public.user_roles (user_id, role)
    VALUES (p_user_id, p_role) ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS v_filas = ROW_COUNT;
  ELSE
    IF p_role = 'admin'::public.app_role THEN
      IF p_user_id = p_actor_id THEN
        RAISE EXCEPTION 'no puedes quitarte a ti mismo el rol de admin' USING ERRCODE = '22023';
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM public.user_roles
        WHERE role = 'admin'::public.app_role AND user_id <> p_user_id
      ) THEN
        RAISE EXCEPTION 'no se puede retirar al último administrador' USING ERRCODE = '22023';
      END IF;
    END IF;
    DELETE FROM public.user_roles WHERE user_id = p_user_id AND role = p_role;
    GET DIAGNOSTICS v_filas = ROW_COUNT;
  END IF;

  IF v_filas > 0 THEN
    INSERT INTO public.audit_log (
      actor_id,
      action,
      target_type,
      target_id,
      metadata
    ) VALUES (
      p_actor_id,
      CASE WHEN p_grant THEN 'grant_role' ELSE 'revoke_role' END,
      'user_role',
      p_user_id::text,
      jsonb_build_object('role', p_role::text)
    );
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_set_user_role_secure(uuid, uuid, public.app_role, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_set_user_role_secure(uuid, uuid, public.app_role, boolean)
  TO service_role;

-- ---------------------------------------------------------------------------
-- 2b. moderate_review: versionada en repo, guarda 42501 y audit_log atomico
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

REVOKE ALL ON FUNCTION public.moderate_review(uuid, boolean, boolean)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.moderate_review(uuid, boolean, boolean)
  TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. moderate_set_content_hidden: bitacora atomica en audit_log para admin y mod
-- ---------------------------------------------------------------------------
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

REVOKE ALL ON FUNCTION public.moderate_set_content_hidden(text, uuid, boolean)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.moderate_set_content_hidden(text, uuid, boolean)
  TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. RPCs atomicas para resolver y desestimar reportes con audit_log garantizado
-- ---------------------------------------------------------------------------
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

REVOKE ALL ON FUNCTION public.moderate_resolve_report_atomic(uuid, text, boolean, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.moderate_resolve_report_atomic(uuid, text, boolean, text)
  TO authenticated, service_role;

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

REVOKE ALL ON FUNCTION public.moderate_dismiss_reports_for_target_atomic(public.report_target_type, uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.moderate_dismiss_reports_for_target_atomic(public.report_target_type, uuid)
  TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. RLS de minimo privilegio para moderator en messages y chat-media
-- ---------------------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS vicino_guard;
REVOKE CREATE ON SCHEMA vicino_guard FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION vicino_guard.mensaje_tiene_reporte_activo(p_message_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT p_message_id IS NOT NULL AND EXISTS (
    SELECT 1
      FROM public.reports r
     WHERE r.target_type = 'message'::public.report_target_type
       AND r.target_id = p_message_id
       AND r.status IN ('pending'::public.report_status, 'reviewed'::public.report_status)
  );
$function$;

REVOKE ALL ON FUNCTION vicino_guard.mensaje_tiene_reporte_activo(uuid)
  FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA vicino_guard TO authenticated;
GRANT EXECUTE ON FUNCTION vicino_guard.mensaje_tiene_reporte_activo(uuid)
  TO authenticated;

CREATE OR REPLACE FUNCTION vicino_guard.objeto_chat_tiene_reporte_activo(p_object_name text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT p_object_name IS NOT NULL AND EXISTS (
    SELECT 1
      FROM public.reports r
      JOIN public.messages m ON m.id = r.target_id
     WHERE r.target_type = 'message'::public.report_target_type
       AND r.status IN ('pending'::public.report_status, 'reviewed'::public.report_status)
       AND jsonb_typeof(m.attachments) = 'array'
       AND EXISTS (
         SELECT 1
           FROM jsonb_array_elements(m.attachments) AS e
          WHERE e ->> 'path' = p_object_name
       )
  );
$function$;

REVOKE ALL ON FUNCTION vicino_guard.objeto_chat_tiene_reporte_activo(text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION vicino_guard.objeto_chat_tiene_reporte_activo(text)
  TO authenticated;

ALTER POLICY "block_aware_messages_select" ON public.messages
  USING (
    public.has_role((select auth.uid()), 'admin'::public.app_role)
    OR (
      public.has_role((select auth.uid()), 'moderator'::public.app_role)
      AND vicino_guard.mensaje_tiene_reporte_activo(messages.id)
    )
    OR (
      EXISTS (
        SELECT 1 FROM public.chats
         WHERE chats.id = messages.chat_id
           AND (
             chats.comprador_id = (select auth.uid())
             OR chats.vendedor_id = (select auth.uid())
           )
      )
      AND is_hidden = false
      AND NOT (autor_id = ANY ((SELECT vicino_guard.bloqueados_conmigo())::uuid[]))
    )
  );

DO $storage_policy$
BEGIN
  IF to_regclass('storage.objects') IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM pg_policies
        WHERE schemaname = 'storage'
          AND tablename = 'objects'
          AND policyname = 'chat media: leer si soy del chat o modero'
     ) THEN
    EXECUTE $sql$
      ALTER POLICY "chat media: leer si soy del chat o modero" ON storage.objects
        USING (
          bucket_id = 'chat-media'
          AND (
            EXISTS (
              SELECT 1 FROM public.chats c
               WHERE c.id::text = (storage.foldername(name))[1]
                 AND ((SELECT auth.uid()) IN (c.comprador_id, c.vendedor_id))
            )
            OR public.has_role((SELECT auth.uid()), 'admin'::public.app_role)
            OR (
              public.has_role((SELECT auth.uid()), 'moderator'::public.app_role)
              AND vicino_guard.objeto_chat_tiene_reporte_activo(name)
            )
          )
        );
    $sql$;
  END IF;
END
$storage_policy$;

-- ---------------------------------------------------------------------------
-- 6. delete_user_data: bloquear eliminacion de la unica cuenta admin restante
--    Conserva integro el cuerpo de 20261214120000 (incluidos sus 5 candados y
--    exactamente tres FOR UPDATE) mas la guardia serializada de ultimo admin.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.delete_user_data(target_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  deleted_summary JSONB := '{}'::JSONB;
  cnt INTEGER;
  v_comunidad  UUID;
  v_tocadas    INTEGER := 0;
  v_archivadas INTEGER := 0;
BEGIN
  IF auth.uid() IS NOT NULL AND auth.uid() != target_user_id THEN
    RAISE EXCEPTION 'Unauthorized: cannot delete another user''s data'
      USING ERRCODE = '42501';
  END IF;

  IF auth.uid() IS NULL
     AND coalesce(current_setting('request.jwt.claims', true)::jsonb ->> 'role', '') <> 'service_role'
     AND session_user <> 'postgres' THEN
    RAISE EXCEPTION 'Unauthorized: sin sesion propia esta funcion solo la puede llamar service_role'
      USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.user_roles
     WHERE user_id = target_user_id AND role = 'admin'::public.app_role
  ) THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('vicino:user_roles:admin', 0));
    IF NOT EXISTS (
      SELECT 1 FROM public.user_roles
       WHERE role = 'admin'::public.app_role AND user_id <> target_user_id
    ) THEN
      RAISE EXCEPTION 'Cannot delete the sole remaining admin account'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  -- ---------------------------------------------------------------------
  -- CANDADOS (20261214120000, seccion 7). Antes de escribir nada, lo que el
  -- borrado va a tocar, en el orden de la cabecera de esa migracion.
  -- ---------------------------------------------------------------------
  -- 1. La llave de membresia de la persona: salir, sacarla, asistir,
  --    canjear y crear un enlace la toman primero, y hacen fila con esto.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('comunidad:membresia:' || target_user_id::text, 0));

  -- 2. Sus enlaces, por id, y creada_por a NULL. El ON DELETE SET NULL del
  --    perfil lo haria al final, con communities ya tomada; se hace aqui y
  --    se cuenta, como resolved_by.
  PERFORM 1
     FROM public.community_invites i
    WHERE i.creada_por = target_user_id
    ORDER BY i.id
      FOR UPDATE;
  UPDATE public.community_invites SET creada_por = NULL
   WHERE creada_por = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('community_invites_anonymized', cnt);

  -- 3. La llave de mando de cada comunidad de la que es duena, por id. El
  --    traspaso de abajo la vuelve a pedir, y es reentrante.
  FOR v_comunidad IN
    SELECT m.community_id
      FROM public.community_members m
     WHERE m.user_id = target_user_id
       AND m.left_at IS NULL
       AND m.role    = 'owner'
     ORDER BY m.community_id
  LOOP
    PERFORM pg_advisory_xact_lock(
      hashtextextended('comunidad:mando:' || v_comunidad::text, 0));
  END LOOP;

  -- 4. Las publicaciones que el borrado escribe: las suyas, las madres de
  --    sus comentarios (comentarios_count) y las que le gustaron
  --    (likes_count). Y los hilos de los eventos del paso 5, sean de quien
  --    sean: si creo un evento y va a el, la cascada escribe esa fila dos
  --    veces y la segunda vuelve a correr la FK del hilo (FOR KEY SHARE);
  --    con el hilo ya tomado, no espera.
  PERFORM 1
     FROM public.community_posts p
    WHERE p.id IN (SELECT p2.id FROM public.community_posts p2
                    WHERE p2.author_id = target_user_id
                   UNION
                   SELECT p2.parent_post_id FROM public.community_posts p2
                    WHERE p2.author_id = target_user_id
                   UNION
                   SELECT l.post_id FROM public.community_post_likes l
                    WHERE l.user_id = target_user_id
                   UNION
                   SELECT e.post_id FROM public.community_events e
                    WHERE e.creado_por = target_user_id
                       OR e.id IN (SELECT r.event_id FROM public.community_event_rsvps r
                                    WHERE r.user_id = target_user_id))
    ORDER BY p.id
      FOR UPDATE;

  -- 5. Los eventos que el borrado escribe: los que creo (creado_por), a los
  --    que va (asistentes_count) y los de los hilos que escribio (post_id).
  PERFORM 1
     FROM public.community_events e
    WHERE e.creado_por = target_user_id
       OR e.id IN (SELECT r.event_id FROM public.community_event_rsvps r
                    WHERE r.user_id = target_user_id)
       OR e.post_id IN (SELECT p2.id FROM public.community_posts p2
                         WHERE p2.author_id = target_user_id)
    ORDER BY e.id
      FOR UPDATE;

  -- Messages authored by user
  DELETE FROM public.messages WHERE autor_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('messages', cnt);

  -- Chats where user is buyer or seller
  DELETE FROM public.chats
    WHERE comprador_id = target_user_id OR vendedor_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('chats', cnt);

  -- Favorites
  DELETE FROM public.favorites WHERE usuario_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('favorites', cnt);

  -- Reviews authored by user
  DELETE FROM public.reviews WHERE reviewer_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('reviews_authored', cnt);

  DELETE FROM public.reviews
    WHERE product_id IN (
      SELECT id FROM public.products_services WHERE creador_id = target_user_id
    );
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('reviews_on_user_products', cnt);

  UPDATE public.reviews
    SET reviewed_id = NULL,
        anonymized_at = NOW()
    WHERE reviewed_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('reviews_received_anonymized', cnt);

  -- Sale confirmations
  DELETE FROM public.sale_confirmations
    WHERE buyer_id = target_user_id OR seller_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('sale_confirmations', cnt);

  -- Coupons
  DELETE FROM public.coupons WHERE vendedor_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('coupons', cnt);

  -- Disputes
  DELETE FROM public.disputes
    WHERE reporter_id = target_user_id OR reported_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('disputes', cnt);

  -- Notifications
  DELETE FROM public.notifications WHERE user_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('notifications', cnt);

  -- Verifications (seller + trust)
  DELETE FROM public.seller_verification WHERE user_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('seller_verifications', cnt);

  DELETE FROM public.trust_level_verification WHERE user_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('trust_verifications', cnt);

  -- Bookings
  DELETE FROM public.bookings
    WHERE comprador_id = target_user_id OR vendedor_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('bookings', cnt);

  -- Service availability (via user's listings)
  DELETE FROM public.service_availability
    WHERE servicio_id IN (
      SELECT id FROM public.products_services WHERE creador_id = target_user_id
    );
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('service_availability', cnt);

  -- Product variants (via user's products)
  DELETE FROM public.product_variants
    WHERE producto_id IN (
      SELECT id FROM public.products_services WHERE creador_id = target_user_id
    );
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('product_variants', cnt);

  -- Media assets for user's products/services
  DELETE FROM public.media_assets
    WHERE owner_type IN ('producto', 'servicio')
      AND owner_id IN (
        SELECT id FROM public.products_services WHERE creador_id = target_user_id
      );
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('media_assets_products', cnt);

  -- Media assets for user's profile
  DELETE FROM public.media_assets
    WHERE owner_type = 'profile' AND owner_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('media_assets_profile', cnt);

  -- Products and services
  DELETE FROM public.products_services WHERE creador_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('products_services', cnt);

  -- Roles
  DELETE FROM public.user_roles WHERE user_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('user_roles', cnt);

  -- Comunidades
  FOR v_comunidad IN
    SELECT m.community_id
      FROM public.community_members m
     WHERE m.user_id = target_user_id
       AND m.left_at IS NULL
       AND m.role    = 'owner'
     ORDER BY m.community_id
  LOOP
    PERFORM public.comunidad_traspasa_mando(v_comunidad, target_user_id);
    v_tocadas := v_tocadas + 1;
    IF EXISTS (SELECT 1 FROM public.communities c
                WHERE c.id = v_comunidad AND c.owner_id IS NULL) THEN
      v_archivadas := v_archivadas + 1;
    END IF;
  END LOOP;
  deleted_summary := deleted_summary
    || jsonb_build_object('communities_traspasadas', v_tocadas)
    || jsonb_build_object('communities_archivadas',  v_archivadas);

  DELETE FROM public.community_post_likes WHERE user_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('community_post_likes', cnt);

  DELETE FROM public.community_posts WHERE author_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('community_posts', cnt);

  DELETE FROM public.community_join_requests WHERE user_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('community_join_requests', cnt);

  UPDATE public.community_join_requests SET resolved_by = NULL
   WHERE resolved_by = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('community_join_requests_resolved_anonymized', cnt);

  DELETE FROM public.community_members WHERE user_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('community_memberships', cnt);

  DELETE FROM public.community_post_quota WHERE user_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('community_post_quota', cnt);

  -- Profile (last, before auth.users)
  DELETE FROM public.profiles WHERE id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('profile', cnt);

  -- Account deletion compliance log
  INSERT INTO public.account_deletion_log (
    deleted_user_id,
    deleted_at,
    summary
  ) VALUES (
    target_user_id,
    NOW(),
    deleted_summary
  );

  RETURN jsonb_build_object(
    'success', true,
    'user_id', target_user_id,
    'deleted_at', NOW(),
    'summary', deleted_summary
  );
END;
$function$;

COMMENT ON FUNCTION public.delete_user_data(uuid) IS
  'Borrado de cuenta. Enumera y cuenta a mano cada tabla porque deleted_summary se archiva en account_deletion_log como evidencia. Desde 20261214120000, antes de escribir nada, toma la llave comunidad:membresia de la persona, bloquea sus enlaces y les pone creada_por a NULL (community_invites_anonymized), toma la llave de mando de cada comunidad de la que es duena y bloquea con FOR UPDATE, por id, las publicaciones y los eventos que va a escribir: el orden de la cabecera de esa migracion, para no cruzarse (40P01) con salir, sacar, asistir, canjear ni con moderar el hilo de un evento. Incluye el traspaso determinista del mando (comunidad_traspasa_mando), las solicitudes de union propias y la anonimizacion de resolved_by, mas la guardia serializada contra baja de la unica cuenta admin activa (20261215200000). Solo service_role (o SQL directo como postgres).';

revoke all on function public.delete_user_data(uuid) from public, anon, authenticated;
grant execute on function public.delete_user_data(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 7. Verificacion en la misma transaccion
-- ---------------------------------------------------------------------------
DO $verify$
DECLARE
  v_role_fn constant text := 'public.admin_set_user_role_secure(uuid, uuid, public.app_role, boolean)';
  v_delete_def text;
  v_msg_policy text;
  v_fn text;
BEGIN
  IF has_function_privilege('anon', v_role_fn, 'EXECUTE')
     OR has_function_privilege('authenticated', v_role_fn, 'EXECUTE')
     OR NOT has_function_privilege('service_role', v_role_fn, 'EXECUTE') THEN
    RAISE EXCEPTION 'ACL invalido en admin_set_user_role_secure';
  END IF;

  IF pg_get_functiondef(to_regprocedure(v_role_fn)) ~ 'has_role\(' THEN
    RAISE EXCEPTION 'admin_set_user_role_secure sigue usando has_role';
  END IF;

  IF pg_get_functiondef(to_regprocedure(v_role_fn)) !~ 'audit_log' THEN
    RAISE EXCEPTION 'admin_set_user_role_secure no escribe en audit_log';
  END IF;

  FOREACH v_fn IN ARRAY ARRAY[
    'public.moderate_review(uuid, boolean, boolean)',
    'public.moderate_set_content_hidden(text, uuid, boolean)',
    'public.moderate_resolve_report_atomic(uuid, text, boolean, text)',
    'public.moderate_dismiss_reports_for_target_atomic(public.report_target_type, uuid)'
  ] LOOP
    IF has_function_privilege('anon', v_fn, 'EXECUTE')
       OR NOT has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'ACL invalido en %', v_fn;
    END IF;
    IF pg_get_functiondef(to_regprocedure(v_fn)) !~ 'audit_log' THEN
      RAISE EXCEPTION '% no escribe en audit_log', v_fn;
    END IF;
  END LOOP;

  FOREACH v_fn IN ARRAY ARRAY[
    'vicino_guard.mensaje_tiene_reporte_activo(uuid)',
    'vicino_guard.objeto_chat_tiene_reporte_activo(text)'
  ] LOOP
    IF has_function_privilege('anon', v_fn, 'EXECUTE')
       OR NOT has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'ACL invalido en %', v_fn;
    END IF;
  END LOOP;

  SELECT coalesce(qual, '')
    INTO v_msg_policy
    FROM pg_policies
   WHERE schemaname = 'public'
     AND tablename = 'messages'
     AND policyname = 'block_aware_messages_select';

  IF v_msg_policy NOT LIKE '%mensaje_tiene_reporte_activo%' THEN
    RAISE EXCEPTION 'block_aware_messages_select no acoto al moderador';
  END IF;

  IF has_function_privilege('anon', 'public.delete_user_data(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.delete_user_data(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.delete_user_data(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'ACL invalido en delete_user_data';
  END IF;

  v_delete_def := pg_get_functiondef(to_regprocedure('public.delete_user_data(uuid)'));
  IF position('comunidad:membresia:' in v_delete_def) = 0
     OR position('community_invites' in v_delete_def) = 0
     OR position('community_posts' in v_delete_def) = 0
     OR position('community_join_requests' in v_delete_def) = 0
     OR position('comunidad_traspasa_mando' in v_delete_def) = 0
     OR position('sole remaining admin' in v_delete_def) = 0 THEN
    RAISE EXCEPTION 'delete_user_data perdio ramas requeridas';
  END IF;
END
$verify$;
