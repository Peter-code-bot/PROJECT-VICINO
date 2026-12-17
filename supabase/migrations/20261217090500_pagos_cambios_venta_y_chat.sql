-- Pago al recibir: la venta, la baja y el chat (T-06 de
-- openspec/changes/2026-12-06-pago-al-recibir/tasks.md).
--
--   expire_stale_confirmations  el cuerpo de 20260320000007:96-108 con
--                               AND modo_cobro = 'directo': una venta
--                               protegida vence por su orden (vencer_ordenes),
--                               y pagos_guardia_venta_protegida la rechazaria.
--   delete_user_data            el cuerpo de 20261215200000 (seccion 6, la
--                               ultima definicion al escribir esto: la de
--                               20261214120000 mas la guardia del ultimo
--                               admin) con el chequeo de pagos entre las
--                               guardas y los CANDADOS. Mismos permisos: solo
--                               service_role.
--   pagos_bloquea_baja          orden viva o cerrada hace menos de 120 dias.
--   pagos_anonimizar_usuario    quita a la persona de ordenes, reclamos,
--                               bitacora y cuenta de cobro.
--   pagos_guardia_borrado_venta BEFORE DELETE en sale_confirmations: una
--                               venta con orden viva no se borra, ni por la
--                               cascada del producto (PT409 venta_con_orden_viva).
--   zz_pagos_codigo_en_chat     BEFORE INSERT en messages (user_text): tapa el
--                               codigo de entrega vigente de una orden entre
--                               las dos personas del chat, congela el codigo y
--                               lo anota en la bitacora. Va el ultimo de los
--                               BEFORE INSERT (zz_) y nunca rompe el chat: si
--                               falla, deja pasar el mensaje con un WARNING.
--
-- Orden de archivos: 20261215200000_permisos_admin_moderador_y_bitacora.sql
-- reescribe delete_user_data (sobre la de 20261214120000) y ordena ANTES de
-- este archivo, asi que aqui se parte de su cuerpo y este gana. Quien cambie delete_user_data despues de esto tiene que
-- conservar las dos lineas de pagos.
--
-- Sin BEGIN/COMMIT: scripts/apply-migration.mjs envuelve el archivo.
-- Reversion: docs/rollback/20261217090500_pagos_cambios_venta_y_chat_rollback.sql

SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- La venta
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION expire_stale_confirmations()
RETURNS INTEGER AS $$
DECLARE
  expired_count INTEGER;
BEGIN
  UPDATE sale_confirmations
  SET status = 'expired', updated_at = NOW()
  WHERE status = 'pending_confirmation'
    AND created_at < NOW() - INTERVAL '72 hours'
    AND modo_cobro = 'directo';
  GET DIAGNOSTICS expired_count = ROW_COUNT;
  RETURN expired_count;
END;
$$ LANGUAGE plpgsql;

CREATE FUNCTION public.pagos_guardia_borrado_venta()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF public.pagos_venta_con_orden_viva(OLD.id) THEN
    RAISE EXCEPTION 'pagos: la venta tiene una orden viva' USING ERRCODE = 'PT409', HINT = 'venta_con_orden_viva';
  END IF;
  RETURN OLD;
END
$$;

CREATE TRIGGER pagos_guardia_borrado_venta
  BEFORE DELETE ON public.sale_confirmations
  FOR EACH ROW EXECUTE FUNCTION public.pagos_guardia_borrado_venta();

-- ---------------------------------------------------------------------------
-- La baja
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.pagos_bloquea_baja(p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.ordenes_pago o
     WHERE (o.buyer_id = p_user_id OR o.seller_id = p_user_id)
       AND (o.estado IN ('pendiente_pago', 'autorizada', 'captura_pendiente', 'captura_fallida', 'en_disputa')
            OR coalesce(o.cerrada_at, o.actualizada_at) > now() - interval '120 days'))
$$;

-- Devuelve cuantas ordenes tenian a la persona. La bitacora solo admite poner
-- actor_id en NULL (pagos_historial_inmutable). Tambien quita a la persona de
-- lo que dice quien hizo algo (operaciones, reclamos que resolvio, alertas que
-- atendio). Los archivos de evidencia del bucket privado no se tocan aqui.
CREATE FUNCTION public.pagos_anonimizar_usuario(p_user_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ordenes uuid[];
BEGIN
  IF p_user_id IS NULL THEN
    RETURN 0;
  END IF;
  SELECT coalesce(array_agg(o.id ORDER BY o.id), '{}') INTO v_ordenes
    FROM (SELECT o2.id FROM public.ordenes_pago o2
           WHERE o2.buyer_id = p_user_id OR o2.seller_id = p_user_id
           ORDER BY o2.id FOR UPDATE) o;

  UPDATE public.ordenes_pago o
     SET buyer_id  = CASE WHEN o.buyer_id = p_user_id THEN NULL ELSE o.buyer_id END,
         seller_id = CASE WHEN o.seller_id = p_user_id THEN NULL ELSE o.seller_id END,
         chat_id   = NULL,
         actualizada_at = now()
   WHERE o.id = ANY (v_ordenes);

  UPDATE public.ordenes_reclamos r
     SET descripcion = CASE WHEN r.descripcion IS NULL THEN NULL ELSE '[eliminado por baja]' END,
         respuesta   = CASE WHEN r.respuesta IS NULL THEN NULL ELSE '[eliminado por baja]' END,
         evidencia   = '{}'
   WHERE r.orden_id = ANY (v_ordenes);

  UPDATE public.ordenes_historial h SET actor_id = NULL WHERE h.actor_id = p_user_id;
  UPDATE public.pagos_operaciones op SET actor_id = NULL WHERE op.actor_id = p_user_id;
  UPDATE public.ordenes_reclamos r SET resuelto_por = NULL WHERE r.resuelto_por = p_user_id;
  UPDATE public.pagos_alertas a SET atendida_por = NULL WHERE a.atendida_por = p_user_id;
  UPDATE public.pagos_cuentas_vendedor cv SET user_id = NULL, actualizada_at = now() WHERE cv.user_id = p_user_id;

  RETURN cardinality(v_ordenes);
END
$$;

-- delete_user_data: el cuerpo de 20261215200000 sin cambiar una linea, con el
-- bloque PAGO AL RECIBIR despues de las guardas (la del ultimo admin incluida)
-- y antes de los CANDADOS.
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

  -- PAGO AL RECIBIR (20261217090500). Con una orden viva o cerrada hace menos
  -- de 120 dias no hay baja (PT409 cuenta_con_ordenes, antes de tomar ni
  -- escribir nada); si no, las ordenes, sus reclamos y la bitacora quedan sin
  -- la persona antes de los borrados de abajo.
  IF public.pagos_bloquea_baja(target_user_id) THEN
    RAISE EXCEPTION 'cuenta_con_ordenes' USING ERRCODE = 'PT409', HINT = 'cuenta_con_ordenes';
  END IF;
  PERFORM public.pagos_anonimizar_usuario(target_user_id);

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
  'Borrado de cuenta. Enumera y cuenta a mano cada tabla porque deleted_summary se archiva en account_deletion_log como evidencia. Desde 20261217090500 (Pago al recibir), justo despues de las guardas: con una orden de pago viva o cerrada hace menos de 120 dias rechaza con PT409 cuenta_con_ordenes (pagos_bloquea_baja), y si no, quita a la persona de ordenes, reclamos, bitacora y cuenta de cobro (pagos_anonimizar_usuario). Desde 20261214120000, antes de escribir nada, toma la llave comunidad:membresia de la persona, bloquea sus enlaces y les pone creada_por a NULL (community_invites_anonymized), toma la llave de mando de cada comunidad de la que es duena y bloquea con FOR UPDATE, por id, las publicaciones y los eventos que va a escribir: el orden de la cabecera de esa migracion, para no cruzarse (40P01) con salir, sacar, asistir, canjear ni con moderar el hilo de un evento. Incluye el traspaso determinista del mando (comunidad_traspasa_mando), las solicitudes de union propias y la anonimizacion de resolved_by, mas la guardia serializada contra baja de la unica cuenta admin activa (20261215200000). Solo service_role (o SQL directo como postgres).';

REVOKE ALL ON FUNCTION public.delete_user_data(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_user_data(uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- El chat
-- ---------------------------------------------------------------------------
-- Toma los digitos del texto (los de ancho completo pasan a ASCII), los
-- primeros 200, y compara cada ventana de 6 con el HMAC del codigo vigente de
-- cada orden autorizada entre las dos personas del chat, leyendo la llave una
-- vez. Si coincide, reemplaza el texto (no rechaza: con RAISE la anotacion se
-- perderia), congela el codigo y anota codigo_en_chat. Lo escribe antes de
-- tocar NEW, asi un error a medias deja pasar el mensaje tal cual.
CREATE FUNCTION public.pagos_filtro_codigo_chat()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_comprador uuid;
  v_vendedor  uuid;
  v_ordenes   uuid[];
  v_digitos   text;
  v_llave     text;
  v_orden     uuid;
  v_hmac      text;
  v_hallada   uuid;
  i           integer;
BEGIN
  BEGIN
    IF NEW.message_type IS DISTINCT FROM 'user_text' OR NEW.texto IS NULL THEN
      RETURN NEW;
    END IF;
    SELECT c.comprador_id, c.vendedor_id INTO v_comprador, v_vendedor
      FROM public.chats c WHERE c.id = NEW.chat_id;
    IF v_comprador IS NULL OR v_vendedor IS NULL THEN
      RETURN NEW;
    END IF;
    SELECT array_agg(o.id ORDER BY o.id) INTO v_ordenes
      FROM public.ordenes_pago o
      JOIN public.ordenes_codigo_entrega ce ON ce.orden_id = o.id
     WHERE o.estado = 'autorizada'
       AND ce.codigo_hmac IS NOT NULL AND ce.vence_at > now()
       AND ((o.buyer_id = v_comprador AND o.seller_id = v_vendedor)
         OR (o.buyer_id = v_vendedor AND o.seller_id = v_comprador));
    IF v_ordenes IS NULL THEN
      RETURN NEW;
    END IF;

    v_digitos := left(regexp_replace(
      translate(NEW.texto,
        chr(65296) || chr(65297) || chr(65298) || chr(65299) || chr(65300)
          || chr(65301) || chr(65302) || chr(65303) || chr(65304) || chr(65305),
        '0123456789'),
      '[^0-9]', '', 'g'), 200);
    IF char_length(v_digitos) < 6 THEN
      RETURN NEW;
    END IF;

    SELECT s.decrypted_secret INTO v_llave
      FROM vault.decrypted_secrets s WHERE s.name = 'pagos_codigo_llave';

    <<ventanas>>
    FOREACH v_orden IN ARRAY v_ordenes LOOP
      SELECT ce.codigo_hmac INTO v_hmac FROM public.ordenes_codigo_entrega ce WHERE ce.orden_id = v_orden;
      FOR i IN 1 .. char_length(v_digitos) - 5 LOOP
        IF public.pagos_hmac_codigo(v_orden, substr(v_digitos, i, 6), v_llave) = v_hmac THEN
          v_hallada := v_orden;
          EXIT ventanas;
        END IF;
      END LOOP;
    END LOOP;
    IF v_hallada IS NULL THEN
      RETURN NEW;
    END IF;

    -- Mismo orden de candados que validar_codigo_entrega y revelar_codigo_entrega
    -- (primero el chat, luego el codigo), para no trabarse con ellas.
    PERFORM 1 FROM public.chats c WHERE c.id = NEW.chat_id FOR UPDATE;
    UPDATE public.ordenes_codigo_entrega SET congelado = true WHERE orden_id = v_hallada;
    INSERT INTO public.ordenes_historial (orden_id, de, a, evento, actor_id, datos)
    VALUES (v_hallada, NULL, NULL, 'codigo_en_chat', NEW.autor_id, jsonb_build_object('mensaje', NEW.id));
    NEW.texto := 'C' || chr(243) || 'digo oculto: nunca compartas tu c' || chr(243)
      || 'digo de Pago al recibir.';
    RETURN NEW;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'pagos_filtro_codigo_chat %', SQLSTATE;
    RETURN NEW;
  END;
END
$$;

CREATE TRIGGER zz_pagos_codigo_en_chat
  BEFORE INSERT ON public.messages
  FOR EACH ROW EXECUTE FUNCTION public.pagos_filtro_codigo_chat();

-- ---------------------------------------------------------------------------
-- Privilegios
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.pagos_bloquea_baja(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pagos_anonimizar_usuario(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pagos_guardia_borrado_venta() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pagos_filtro_codigo_chat() FROM PUBLIC, anon, authenticated, service_role;

DO $verify$
DECLARE
  f   text;
  rol text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.pagos_bloquea_baja(uuid)', 'public.pagos_anonimizar_usuario(uuid)',
    'public.pagos_guardia_borrado_venta()', 'public.pagos_filtro_codigo_chat()']
  LOOP
    FOREACH rol IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
      IF has_function_privilege(rol, f, 'EXECUTE') THEN
        RAISE EXCEPTION 'pagos: % puede ejecutar %', rol, f;
      END IF;
    END LOOP;
    IF (SELECT NOT p.prosecdef OR p.proconfig IS NULL OR NOT ('search_path=""' = ANY (p.proconfig))
          FROM pg_catalog.pg_proc p WHERE p.oid = f::regprocedure) THEN
      RAISE EXCEPTION 'pagos: % sin SECURITY DEFINER o sin search_path vacio', f;
    END IF;
  END LOOP;

  IF NOT has_function_privilege('service_role', 'public.delete_user_data(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'pagos: service_role no puede ejecutar delete_user_data';
  END IF;
  FOREACH rol IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF has_function_privilege(rol, 'public.delete_user_data(uuid)', 'EXECUTE') THEN
      RAISE EXCEPTION 'pagos: % puede ejecutar delete_user_data', rol;
    END IF;
  END LOOP;
  IF position('pagos_bloquea_baja' IN pg_get_functiondef('public.delete_user_data(uuid)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'pagos: delete_user_data sin el chequeo de pagos';
  END IF;
  IF position('Cannot delete the sole remaining admin account' IN pg_get_functiondef('public.delete_user_data(uuid)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'pagos: delete_user_data perdio la guardia del ultimo admin de 20261215200000';
  END IF;
  IF position('modo_cobro' IN pg_get_functiondef('public.expire_stale_confirmations()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'pagos: expire_stale_confirmations sin el filtro de modo_cobro';
  END IF;

  -- El filtro corre el ultimo de los BEFORE INSERT de messages (orden por nombre).
  IF (SELECT t.tgname FROM pg_catalog.pg_trigger t
       WHERE t.tgrelid = 'public.messages'::regclass AND NOT t.tgisinternal
         AND (t.tgtype & 2) = 2 AND (t.tgtype & 4) = 4
       ORDER BY t.tgname DESC LIMIT 1) <> 'zz_pagos_codigo_en_chat' THEN
    RAISE EXCEPTION 'pagos: zz_pagos_codigo_en_chat no es el ultimo BEFORE INSERT de messages';
  END IF;
END
$verify$;
