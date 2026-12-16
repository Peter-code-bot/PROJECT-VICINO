-- Reversion de 20261216140500_pagos_cambios_venta_y_chat. Se corre a mano, como postgres.
--
-- Antes, correr la reversa de 20261216140600 (el cron).
--
-- Devuelve expire_stale_confirmations al cuerpo de 20260320000007:96-108 y
-- delete_user_data al de 20261214120000 (seccion 7), la ultima definicion
-- antes de pagos; si otra migracion la cambio despues, restaurar esa en vez
-- de la de aqui. Quita pagos_bloquea_baja, pagos_anonimizar_usuario y los
-- disparadores pagos_guardia_borrado_venta y zz_pagos_codigo_en_chat. No toca
-- datos: lo ya anonimizado y los mensajes ya tapados se quedan asi.
--
-- Sin BEGIN/COMMIT a proposito: scripts/test-pago-al-recibir-sql.ts la corre
-- dentro de su propia transaccion. En psql, envolverla en BEGIN; ... COMMIT;.

SET LOCAL lock_timeout = '5s';

DROP TRIGGER IF EXISTS zz_pagos_codigo_en_chat ON public.messages;
DROP TRIGGER IF EXISTS pagos_guardia_borrado_venta ON public.sale_confirmations;
DROP FUNCTION IF EXISTS public.pagos_filtro_codigo_chat();
DROP FUNCTION IF EXISTS public.pagos_guardia_borrado_venta();

CREATE OR REPLACE FUNCTION expire_stale_confirmations()
RETURNS INTEGER AS $$
DECLARE
  expired_count INTEGER;
BEGIN
  UPDATE sale_confirmations
  SET status = 'expired', updated_at = NOW()
  WHERE status = 'pending_confirmation'
    AND created_at < NOW() - INTERVAL '72 hours';
  GET DIAGNOSTICS expired_count = ROW_COUNT;
  RETURN expired_count;
END;
$$ LANGUAGE plpgsql;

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

DROP FUNCTION IF EXISTS public.pagos_anonimizar_usuario(uuid);
DROP FUNCTION IF EXISTS public.pagos_bloquea_baja(uuid);
