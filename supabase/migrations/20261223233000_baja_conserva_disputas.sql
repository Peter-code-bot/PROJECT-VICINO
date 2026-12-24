-- La baja de una cuenta conserva las disputas en las que estuvo la persona, sin
-- ella, y quita su id de las fotos que puso a una comunidad o a un evento.
--
-- PROBLEMA.
--   1. Una venta en disputa no se puede borrar (la llave de 20260320000013) y
--      delete_user_data borraba la venta antes que la disputa: con una disputa,
--      abierta o cerrada, la baja de cualquiera de las dos personas falla con
--      23503 y no se borra nada. Hoy no hay ninguna, pero la primera dejaria a
--      dos personas sin poder irse.
--   2. Si no fallara, la baja se llevaria el caso entero: quien fue reportado
--      podria cerrar una disputa abierta borrando su cuenta.
--   3. communities.foto_path y community_events.foto_path llevan el id de quien
--      subio la foto (<comunidad>/<persona>/<archivo>). La comunidad o el evento
--      siguen sin esa persona, el archivo se borra con la cuenta y la ruta se
--      quedaba con su id.
--
-- QUE CAMBIA.
--   1. disputes.sale_confirmation_id, reporter_id y reported_id admiten NULL, y
--      las llaves de las dos personas pasan a ON DELETE SET NULL, como ya hacia
--      admin_id y como los reportes desde 20261221204500.
--   2. delete_user_data deja la disputa sin la persona, sin la venta y sin las
--      rutas de sus archivos en vez de borrarla, y lo hace antes de borrar las
--      ventas. Se quedan el motivo, el texto y el estado, y la otra persona si
--      sigue en VICINO.
--   3. delete_user_data deja en NULL esas dos rutas y cuenta cuantas quito.
--      El cuerpo es el de 20261217090500 sin otro cambio.
--
-- QUE NO CAMBIA, y por que sigue bien con esas columnas en NULL.
--   * La llave de la venta, a proposito: una venta en disputa sigue sin poder
--     borrarse. Solo la baja la suelta, y despues de guardar el caso. Borrar la
--     cuenta a mano en el panel de Auth, sin pasar por delete_user_data, se
--     sigue deteniendo si hay una.
--   * «Participants can view own disputes» (auth.uid() = reporter_id o
--     reported_id): con NULL la condicion no es verdadera para nadie, tampoco
--     para un token vivo de la cuenta ya borrada. disputes_admin_lectura no
--     mira a las personas.
--   * resolve_dispute_admin solo escribe estado, nota y admin.
--   * Nadie escribe disputas con su sesion desde 20261206004100. El RPC que un
--     dia las abra tiene que exigir a las dos personas y la venta: la tabla ya
--     no lo hace.
--   * Politicas y permisos de las tres tablas, y las reglas del almacen.
--   * Ninguna fila cambia al aplicarla.
--
-- ORDEN DE LLAVES Y FILAS, el de la cabecera de 20261214120000. Los eventos con
-- una foto suya se suman a los que la baja ya toma por id en el paso 5, y sus
-- hilos al paso 4. Las comunidades se escriben al final, junto al traspaso.
--
-- COMO SE APLICA. Con scripts/apply-migration.mjs, que envuelve el archivo y su
-- fila del ledger en una sola transaccion (aqui no hay BEGIN ni COMMIT). Las
-- llaves toman un candado corto sobre profiles: con lock_timeout, si esta
-- ocupada la migracion falla y se repite, en vez de hacer cola delante de los
-- demas. Es idempotente. No depende de la web: la pagina de disputas lee igual
-- antes y despues.
-- Reversion: docs/rollback/20261223233000_baja_conserva_disputas_rollback.sql.
-- Prueba: scripts/test-baja-conserva-disputas-sql.ts.

SET LOCAL lock_timeout = '5s';

-- El cuerpo de delete_user_data se reescribe entero mas abajo: si en esta base
-- no es ninguno de los dos que se conocen (el de 20261217090500 o el de esta
-- migracion), alguien lo cambio y pisarlo perderia ese cambio.
DO $preflight$
DECLARE
  v_cuerpo text;
BEGIN
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_cuerpo
    FROM pg_proc p
   WHERE p.oid = to_regprocedure('public.delete_user_data(uuid)');
  IF v_cuerpo IS NULL OR v_cuerpo NOT IN ('696fa5c8c097056638e72008a67f08d3', '49d4b3a6877eec55dbda3421277a56db') THEN
    RAISE EXCEPTION 'delete_user_data no es la conocida (md5 %): hay que rehacer esta migracion sobre su cuerpo vivo', v_cuerpo;
  END IF;
END
$preflight$;

-- ---------------------------------------------------------------------------
-- 1. La disputa sobrevive a las personas
-- ---------------------------------------------------------------------------
ALTER TABLE public.disputes
  ALTER COLUMN sale_confirmation_id DROP NOT NULL,
  ALTER COLUMN reporter_id DROP NOT NULL,
  ALTER COLUMN reported_id DROP NOT NULL;

ALTER TABLE public.disputes DROP CONSTRAINT IF EXISTS disputes_reporter_id_fkey;
ALTER TABLE public.disputes
  ADD CONSTRAINT disputes_reporter_id_fkey
  FOREIGN KEY (reporter_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE public.disputes DROP CONSTRAINT IF EXISTS disputes_reported_id_fkey;
ALTER TABLE public.disputes
  ADD CONSTRAINT disputes_reported_id_fkey
  FOREIGN KEY (reported_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

COMMENT ON COLUMN public.disputes.sale_confirmation_id IS
  'La venta en disputa. NULL: se borro con la cuenta de una de las dos personas; el caso se conserva sin ella (20261223233000).';
COMMENT ON COLUMN public.disputes.reporter_id IS
  'Quien abrio la disputa. NULL: esa persona borro su cuenta (20261223233000).';
COMMENT ON COLUMN public.disputes.reported_id IS
  'Contra quien va. NULL: esa persona borro su cuenta (20261223233000).';

-- ---------------------------------------------------------------------------
-- 2. La baja conserva la disputa y suelta las fotos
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
                       OR split_part(e.foto_path, '/', 2) = target_user_id::text
                       OR e.id IN (SELECT r.event_id FROM public.community_event_rsvps r
                                    WHERE r.user_id = target_user_id))
    ORDER BY p.id
      FOR UPDATE;

  -- 5. Los eventos que el borrado escribe: los que creo (creado_por), a los
  --    que va (asistentes_count), los de los hilos que escribio (post_id) y
  --    los que llevan una foto suya (foto_path).
  PERFORM 1
     FROM public.community_events e
    WHERE e.creado_por = target_user_id
       OR split_part(e.foto_path, '/', 2) = target_user_id::text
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

  -- Disputas (20261223233000): se quedan para terminar de revisarlas, sin la
  -- persona ni las rutas de sus archivos, como los reportes. Van antes que las
  -- ventas: una venta en disputa no se puede borrar, y aqui se suelta.
  UPDATE public.disputes d
     SET sale_confirmation_id = NULL,
         reporter_id = NULLIF(d.reporter_id, target_user_id),
         reported_id = NULLIF(d.reported_id, target_user_id),
         evidencia   = ARRAY(SELECT t.ruta
                               FROM unnest(d.evidencia) WITH ORDINALITY AS t(ruta, n)
                              WHERE position(target_user_id::text IN t.ruta) = 0
                              ORDER BY t.n)
   WHERE d.reporter_id = target_user_id
      OR d.reported_id = target_user_id
      OR d.sale_confirmation_id IN (
           SELECT s.id FROM public.sale_confirmations s
            WHERE s.buyer_id = target_user_id OR s.seller_id = target_user_id);
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('disputes_anonymized', cnt);

  -- Sale confirmations
  DELETE FROM public.sale_confirmations
    WHERE buyer_id = target_user_id OR seller_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('sale_confirmations', cnt);

  -- Coupons
  DELETE FROM public.coupons WHERE vendedor_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('coupons', cnt);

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

  -- Fotos que puso a una comunidad o a un evento que siguen (20261223233000).
  -- La ruta es <comunidad>/<persona>/<archivo>: el archivo se borra con la
  -- cuenta, y la ruta sola ya no abre nada y lleva su id.
  UPDATE public.communities c SET foto_path = NULL
   WHERE split_part(c.foto_path, '/', 2) = target_user_id::text;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('communities_sin_foto', cnt);

  -- creado_por va en la misma escritura: escribir dos veces la fila de un
  -- evento vuelve a correr todas sus FK (cabecera de 20261214120000).
  UPDATE public.community_events e
     SET foto_path  = NULL,
         creado_por = NULLIF(e.creado_por, target_user_id)
   WHERE split_part(e.foto_path, '/', 2) = target_user_id::text;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('community_events_sin_foto', cnt);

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
  'Borrado de cuenta. Enumera y cuenta a mano cada tabla porque deleted_summary se archiva en account_deletion_log como evidencia. Desde 20261217090500 (Pago al recibir), justo despues de las guardas: con una orden de pago viva o cerrada hace menos de 120 dias rechaza con PT409 cuenta_con_ordenes (pagos_bloquea_baja), y si no, quita a la persona de ordenes, reclamos, bitacora y cuenta de cobro (pagos_anonimizar_usuario). Desde 20261214120000, antes de escribir nada, toma la llave comunidad:membresia de la persona, bloquea sus enlaces y les pone creada_por a NULL (community_invites_anonymized), toma la llave de mando de cada comunidad de la que es duena y bloquea con FOR UPDATE, por id, las publicaciones y los eventos que va a escribir: el orden de la cabecera de esa migracion, para no cruzarse (40P01) con salir, sacar, asistir, canjear ni con moderar el hilo de un evento. Incluye el traspaso determinista del mando (comunidad_traspasa_mando), las solicitudes de union propias y la anonimizacion de resolved_by, mas la guardia serializada contra baja de la unica cuenta admin activa (20261215200000). Desde 20261223233000 conserva las disputas en las que estuvo la persona, sin ella ni sus archivos (disputes_anonymized), y quita su ruta de la foto de las comunidades y los eventos que siguen (communities_sin_foto, community_events_sin_foto). Solo service_role (o SQL directo como postgres).';

REVOKE ALL ON FUNCTION public.delete_user_data(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_user_data(uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 3. Comprobar que quedo como se queria; si no, se deshace todo.
-- ---------------------------------------------------------------------------
DO $verify$
DECLARE
  v record;
BEGIN
  FOR v IN
    SELECT e.columna, e.tabla, e.accion, k.confdeltype::text AS quedo, a.attnotnull
      FROM (VALUES ('reporter_id',          'public.profiles'::regclass,           'n'),
                   ('reported_id',          'public.profiles'::regclass,           'n'),
                   ('sale_confirmation_id', 'public.sale_confirmations'::regclass, 'a')) AS e(columna, tabla, accion)
      JOIN pg_attribute a ON a.attrelid = 'public.disputes'::regclass AND a.attname = e.columna
      LEFT JOIN pg_constraint k ON k.conrelid = a.attrelid AND k.contype = 'f' AND k.convalidated
       AND k.conname = 'disputes_' || e.columna || '_fkey'
       AND k.confrelid = e.tabla AND k.conkey = ARRAY[a.attnum]
  LOOP
    IF v.quedo IS DISTINCT FROM v.accion THEN
      RAISE EXCEPTION 'la llave de disputes.% hacia % quedo en «%» y debia ser «%»', v.columna, v.tabla, v.quedo, v.accion;
    END IF;
    IF v.attnotnull THEN
      RAISE EXCEPTION 'disputes.% sigue siendo NOT NULL: borrar la cuenta fallaria', v.columna;
    END IF;
  END LOOP;
  -- Otra llave que borre en cascada, o que impida borrar, dejaria el mismo
  -- problema con otro nombre.
  IF EXISTS (SELECT 1 FROM pg_constraint
              WHERE conrelid = 'public.disputes'::regclass AND contype = 'f' AND confdeltype <> 'n'
                AND conname <> 'disputes_sale_confirmation_id_fkey') THEN
    RAISE EXCEPTION 'disputes conserva otra llave que no es ON DELETE SET NULL';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.disputes'::regclass) THEN
    RAISE EXCEPTION 'disputes esta sin RLS';
  END IF;

  IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc
       WHERE oid = 'public.delete_user_data(uuid)'::regprocedure AND prosecdef) IS DISTINCT FROM '49d4b3a6877eec55dbda3421277a56db' THEN
    RAISE EXCEPTION 'delete_user_data no quedo con el cuerpo de esta migracion';
  END IF;
  IF has_function_privilege('anon', 'public.delete_user_data(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.delete_user_data(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'una sesion de la app no debe poder ejecutar delete_user_data';
  END IF;
  IF NOT has_function_privilege('service_role', 'public.delete_user_data(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'service_role perdio delete_user_data: ninguna cuenta podria borrarse';
  END IF;
END
$verify$;

NOTIFY pgrst, 'reload schema';
