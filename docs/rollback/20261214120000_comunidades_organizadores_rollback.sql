-- ===========================================================================
-- Reversion de 20261214120000_comunidades_organizadores.sql
--
-- Deja la base como estaba antes de la migracion:
--   1. delete_user_data vuelve al cuerpo de produccion (20260912230000, 7.19),
--      sin los candados de la seccion 7, con su COMMENT y solo service_role.
--   2. comunidades_limite vuelve a sus 20 claves: la de produccion, guardada
--      en la Tarea 0 (gate0-prod/comunidades_limite.lf.sql), con el COMMENT
--      de 20260916140000 y solo authenticated.
--   3. Se quitan los cinco triggers. evento_sigue_moderacion_del_hilo vive en
--      community_posts, que se queda: se quitan el trigger y su funcion.
--   4. Se borran las seis tablas nuevas.
--   5. Se borran las funciones nuevas.
--   6. Se quitan las tres columnas de organizador de communities.
--
-- BORRA DATOS: enlaces y canjes, eventos y asistencias, vetos, fijadas, y que
-- comunidad tenia organizador verificado y quien lo verifico. Si hay que
-- conservarlos, respaldar antes las seis tablas y las tres columnas.
-- Los avisos ya enviados (notifications) se quedan: son de quien los recibio.
--
-- Se aplica a mano y entera: el BEGIN y el COMMIT de abajo la hacen una sola
-- transaccion. Se puede correr dos veces: todo es CREATE OR REPLACE o
-- IF EXISTS. lock_timeout corta la espera si una sesion larga tiene tomada
-- alguna tabla; en ese caso nada se aplica y se vuelve a correr.
-- ===========================================================================
BEGIN;

SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. delete_user_data: el cuerpo de produccion, copiado sin cambios de
--    20260912230000 (7.19). Misma firma, volatile, SECURITY DEFINER,
--    search_path public.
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
  'Borrado de cuenta. Enumera y cuenta a mano cada tabla porque deleted_summary se archiva en account_deletion_log como evidencia. Incluye el traspaso determinista del mando (comunidad_traspasa_mando) y, desde 20260912230000, las solicitudes de union propias y la anonimizacion de resolved_by. Solo service_role (o SQL directo como postgres).';

REVOKE EXECUTE ON FUNCTION public.delete_user_data(uuid) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.delete_user_data(uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 2. comunidades_limite: la de produccion, copiada sin cambios de
--    gate0-prod/comunidades_limite.lf.sql (sus 20 claves; las seis nuevas,
--    fuera). gate0 no guardo el COMMENT: va el de 20260916140000, la ultima
--    migracion que lo puso.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.comunidades_limite(p_clave text)
 RETURNS integer
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO ''
AS $function$
DECLARE v INT;
BEGIN
  v := CASE p_clave
         WHEN 'comunidades_fundadas_vivas' THEN 3
         -- YA NO SE APLICA (20260916140000): fundar no tiene ventana de 24 h.
         -- La clave sobrevive para que una llamada olvidada devuelva un numero
         -- en vez de un 22023.
         WHEN 'comunidades_fundadas_24h'   THEN 1
         WHEN 'separacion_propias_metros'  THEN 1000
         WHEN 'membresias_vivas'           THEN 20
         WHEN 'membresias_altas_24h'       THEN 10
         WHEN 'publicaciones_24h'          THEN 10
         WHEN 'comentarios_24h'            THEN 60
         WHEN 'reacciones_24h'             THEN 300
         WHEN 'descripciones_24h'          THEN 10
         WHEN 'pagina_muro'                THEN 30
         WHEN 'pagina_descubrir'           THEN 30
         WHEN 'radio_descubrir_metros'     THEN 5000
         -- Archivo 4:
         WHEN 'solicitudes_union_24h'      THEN 10
         WHEN 'moderadores_por_comunidad'  THEN 5
         -- YA NO SE APLICAN (20260916140000): mover el centro es ilimitado en
         -- veces y en distancia. Mismo motivo que arriba para no borrarlas.
         WHEN 'centros_24h'                THEN 2
         WHEN 'centro_radio_metros'        THEN 1000
         WHEN 'pagina_solicitudes'         THEN 30
         -- Archivo 5:
         WHEN 'moderadores_24h'            THEN 10
         -- Archivo 6:
         WHEN 'imagenes_por_publicacion'   THEN 4
         WHEN 'ruta_imagen_caracteres'     THEN 512
         ELSE NULL
       END;
  IF v IS NULL THEN
    RAISE EXCEPTION 'limite desconocido: %', p_clave USING ERRCODE = '22023';
  END IF;
  RETURN v;
END;
$function$;

comment on function public.comunidades_limite(text) is
  'Tabla de cuotas del producto, en un solo sitio. membresias_vivas x pagina_muro = 600 es la cota dura del fan-out del muro unificado. Desde 20260912240000 incluye moderadores_24h; desde 20260916140000, imagenes_por_publicacion (4) y ruta_imagen_caracteres (512). DOS CLAVES SIGUEN AQUI SIN APLICARSE, a proposito: comunidades_fundadas_24h y centros_24h (mas centro_radio_metros) se conservan para que una llamada olvidada devuelva un numero en vez de un 22023, pero fundar ya no tiene ventana de 24 h y mover el centro no tiene limite de veces ni de distancia. Una clave desconocida lanza 22023 a proposito.';

revoke execute on function public.comunidades_limite(text) from public, anon, authenticated;
grant  execute on function public.comunidades_limite(text) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Los cinco triggers. evento_cuenta_asistentes vive en
--    community_event_rsvps: en una segunda corrida esa tabla ya no existe, y
--    por eso va dentro de un DO que lo pregunta antes.
-- ---------------------------------------------------------------------------
DROP TRIGGER IF EXISTS comunidad_veto_membresia ON public.community_members;
DROP TRIGGER IF EXISTS asistencias_sueltas_al_salir ON public.community_members;
DROP TRIGGER IF EXISTS comunidad_veto_solicitud ON public.community_join_requests;
DROP TRIGGER IF EXISTS evento_sigue_moderacion_del_hilo ON public.community_posts;

DO $triggers$
BEGIN
  IF to_regclass('public.community_event_rsvps') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS evento_cuenta_asistentes ON public.community_event_rsvps;
  END IF;
END
$triggers$;

-- ---------------------------------------------------------------------------
-- 4. Las seis tablas, con sus indices y sus FK. Sin CASCADE, a proposito: si
--    algo que no es de esta migracion depende de ellas, la reversion falla
--    entera en vez de llevarselo.
-- ---------------------------------------------------------------------------
DROP TABLE IF EXISTS
  public.community_post_pins,
  public.community_bans,
  public.community_event_rsvps,
  public.community_events,
  public.community_invite_redemptions,
  public.community_invites;

-- ---------------------------------------------------------------------------
-- 5. Las funciones nuevas: las de los triggers y las RPC. delete_user_data y
--    comunidades_limite se quedan, restauradas arriba.
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.comunidad_evento_fin(timestamptz, timestamptz);
DROP FUNCTION IF EXISTS public.comunidad_veto_bloquea_membresia();
DROP FUNCTION IF EXISTS public.comunidad_veto_bloquea_solicitud();
DROP FUNCTION IF EXISTS public.comunidad_evento_cuenta_asistentes();
DROP FUNCTION IF EXISTS public.comunidad_salida_borra_asistencias();
DROP FUNCTION IF EXISTS public.evento_sigue_moderacion_del_hilo();
DROP FUNCTION IF EXISTS public.crear_invitacion_comunidad(uuid, integer, integer, boolean);
DROP FUNCTION IF EXISTS public.revocar_invitacion_comunidad(uuid);
DROP FUNCTION IF EXISTS public.invitaciones_de_comunidad(uuid);
DROP FUNCTION IF EXISTS public.canjear_invitacion_comunidad(text);
DROP FUNCTION IF EXISTS public.vista_invitacion_comunidad(text);
DROP FUNCTION IF EXISTS public.comunidad_notifica_varios(uuid[], text, text, text, jsonb);
DROP FUNCTION IF EXISTS public.comunidad_ve_eventos(uuid);
DROP FUNCTION IF EXISTS public.crear_evento_comunidad(uuid, text, timestamptz, text, text, timestamptz, text,
  double precision, double precision, text, integer);
DROP FUNCTION IF EXISTS public.alternar_asistencia_evento(uuid, boolean);
DROP FUNCTION IF EXISTS public.eventos_de_comunidad(uuid, boolean, integer);
DROP FUNCTION IF EXISTS public.detalle_evento(uuid);
DROP FUNCTION IF EXISTS public.eventos_de_publicaciones(uuid[]);
DROP FUNCTION IF EXISTS public.asistentes_de_evento(uuid, integer, timestamptz);
DROP FUNCTION IF EXISTS public.editar_evento_comunidad(uuid, text, timestamptz, text, text, timestamptz, text,
  double precision, double precision, text, integer);
DROP FUNCTION IF EXISTS public.cancelar_evento_comunidad(uuid);
DROP FUNCTION IF EXISTS public.fijar_publicacion_comunidad(uuid, boolean);
DROP FUNCTION IF EXISTS public.publicaciones_fijadas_de_comunidad(uuid);
DROP FUNCTION IF EXISTS public.verificar_comunidad_organizador(uuid, boolean);
DROP FUNCTION IF EXISTS public.identidad_organizador(uuid);
DROP FUNCTION IF EXISTS public.buscar_comunidades_admin(text, integer);
DROP FUNCTION IF EXISTS public.expulsar_miembro_comunidad(uuid, uuid, boolean);
DROP FUNCTION IF EXISTS public.quitar_veto_comunidad(uuid, uuid);
DROP FUNCTION IF EXISTS public.vetados_de_comunidad(uuid);
DROP FUNCTION IF EXISTS public.numeros_de_mi_comunidad(uuid);

-- ---------------------------------------------------------------------------
-- 6. Las tres columnas de organizador de communities, con sus FK y sus
--    comentarios.
-- ---------------------------------------------------------------------------
ALTER TABLE public.communities
  DROP COLUMN IF EXISTS organizador_id,
  DROP COLUMN IF EXISTS organizador_verificado_at,
  DROP COLUMN IF EXISTS organizador_verificado_por;

NOTIFY pgrst, 'reload schema';

COMMIT;
