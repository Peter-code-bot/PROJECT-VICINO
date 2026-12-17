-- Reversion de 20261215200000_permisos_admin_moderador_y_bitacora.sql
--
-- Restaura las definiciones previas (20261118130000, 20261214120000,
-- moderate_review viva en prod, 20260912100000 y 20260826370000) y retira
-- los objetos nuevos. No borra filas de audit_log.

SET LOCAL lock_timeout = '5s';

DROP INDEX IF EXISTS public.idx_audit_log_security_key_failed;

DROP FUNCTION IF EXISTS public.moderate_resolve_report_atomic(uuid, text, boolean, text);
DROP FUNCTION IF EXISTS public.moderate_dismiss_reports_for_target_atomic(public.report_target_type, uuid);

ALTER POLICY "block_aware_messages_select" ON public.messages
  USING (
    public.has_role((select auth.uid()), 'admin'::public.app_role)
    OR public.has_role((select auth.uid()), 'moderator'::public.app_role)
    OR (
      EXISTS (
        SELECT 1 FROM public.chats
         WHERE chats.id = messages.chat_id
           AND (chats.comprador_id = (select auth.uid())
                OR chats.vendedor_id = (select auth.uid()))
      )
      AND is_hidden = false
      AND NOT (autor_id = ANY ((SELECT vicino_guard.bloqueados_conmigo())::uuid[]))
    )
  );

DO $storage_rollback$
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
            OR public.has_role((SELECT auth.uid()), 'moderator'::public.app_role)
          )
        );
    $sql$;
  END IF;
END
$storage_rollback$;

DROP FUNCTION IF EXISTS vicino_guard.mensaje_tiene_reporte_activo(uuid);
DROP FUNCTION IF EXISTS vicino_guard.objeto_chat_tiene_reporte_activo(text);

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
BEGIN
  IF coalesce((SELECT auth.role()), '') <> 'service_role' THEN
    RAISE EXCEPTION 'forbidden: requiere canal de servidor' USING ERRCODE = '42501';
  END IF;
  IF p_actor_id IS NULL OR p_user_id IS NULL OR p_grant IS NULL
     OR p_role IS NULL OR p_role::text NOT IN ('admin', 'moderator') THEN
    RAISE EXCEPTION 'datos de cambio de rol inválidos' USING ERRCODE = '22023';
  END IF;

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

  IF p_grant THEN
    INSERT INTO public.user_roles (user_id, role)
    VALUES (p_user_id, p_role) ON CONFLICT DO NOTHING;
  ELSE
    IF p_role = 'admin'::public.app_role AND p_user_id = p_actor_id THEN
      RAISE EXCEPTION 'no puedes quitarte a ti mismo el rol de admin' USING ERRCODE = '22023';
    END IF;
    DELETE FROM public.user_roles WHERE user_id = p_user_id AND role = p_role;
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_set_user_role_secure(uuid, uuid, public.app_role, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_set_user_role_secure(uuid, uuid, public.app_role, boolean)
  TO service_role;

CREATE OR REPLACE FUNCTION public.moderate_review(p_review_id uuid, p_visible boolean, p_clear_reported boolean DEFAULT false)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_actor uuid := (SELECT auth.uid());
BEGIN
  IF v_actor IS NULL OR NOT public.has_role(v_actor,'admin'::app_role) THEN
    RAISE EXCEPTION 'forbidden: requiere admin'; END IF;
  UPDATE public.reviews SET visible = p_visible,
    reportada = CASE WHEN p_clear_reported THEN false ELSE reportada END
    WHERE id = p_review_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'review no encontrada: %', p_review_id; END IF;
END; $function$;

REVOKE ALL ON FUNCTION public.moderate_review(uuid, boolean, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.moderate_review(uuid, boolean, boolean) TO authenticated, service_role;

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
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'forbidden: requiere sesion';
  END IF;

  v_is_admin := public.has_role(v_actor, 'admin'::app_role);
  v_is_mod   := public.has_role(v_actor, 'moderator'::app_role);

  IF p_target_type = 'profile' THEN
    IF NOT v_is_admin THEN
      RAISE EXCEPTION 'forbidden: suspender usuarios requiere admin';
    END IF;
    UPDATE public.profiles SET is_hidden = p_hidden WHERE id = p_target_id;
  ELSE
    IF NOT (v_is_admin OR v_is_mod) THEN
      RAISE EXCEPTION 'forbidden: requiere admin o moderator';
    END IF;

    IF p_target_type = 'product' THEN
      UPDATE public.products_services SET is_hidden = p_hidden WHERE id = p_target_id;
    ELSIF p_target_type = 'review' THEN
      UPDATE public.reviews SET is_hidden = p_hidden WHERE id = p_target_id;
    ELSIF p_target_type = 'message' THEN
      UPDATE public.messages SET is_hidden = p_hidden WHERE id = p_target_id;
    ELSIF p_target_type = 'community_post' THEN
      UPDATE public.community_posts SET is_hidden = p_hidden WHERE id = p_target_id;
    ELSE
      RAISE EXCEPTION 'target_type invalido: %', p_target_type;
    END IF;
  END IF;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'target no encontrado: % %', p_target_type, p_target_id;
  END IF;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.moderate_set_content_hidden(text, uuid, boolean)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.moderate_set_content_hidden(text, uuid, boolean)
  TO authenticated, service_role;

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

  -- Sale confirmations (English column names in this table)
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

  -- ---------------------------------------------------------------------
  -- COMUNIDADES (bloque de 20260912220000, con las dos sentencias de
  -- solicitudes anadidas en 20260912230000). Primero el MANDO, luego el
  -- CONTENIDO.
  -- ---------------------------------------------------------------------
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

  -- NUEVO (20260912230000): las solicitudes propias se borran (la FK ya lo
  -- haria en cascada; se enumera para que el log de cumplimiento lo cuente) y
  -- las que esta persona RESOLVIO pierden el resolved_by (ON DELETE SET NULL
  -- tambien lo haria; se hace explicito y se cuenta, como reviews_received).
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

  -- Audit log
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
  'Borrado de cuenta. Enumera y cuenta a mano cada tabla porque deleted_summary se archiva en account_deletion_log como evidencia. Desde 20261214120000, antes de escribir nada, toma la llave comunidad:membresia de la persona, bloquea sus enlaces y les pone creada_por a NULL (community_invites_anonymized), toma la llave de mando de cada comunidad de la que es duena y bloquea con FOR UPDATE, por id, las publicaciones y los eventos que va a escribir: el orden de la cabecera de esa migracion, para no cruzarse (40P01) con salir, sacar, asistir, canjear ni con moderar el hilo de un evento. Incluye el traspaso determinista del mando (comunidad_traspasa_mando), las solicitudes de union propias y la anonimizacion de resolved_by. Solo service_role (o SQL directo como postgres).';

revoke all on function public.delete_user_data(uuid) from public, anon, authenticated;
grant execute on function public.delete_user_data(uuid) to service_role;

DO $ledger_rollback$
BEGIN
  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    EXECUTE $q$DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261215200000'$q$;
  END IF;
END
$ledger_rollback$;
