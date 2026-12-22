-- Moderacion: lo reportado por seguridad infantil lo restaura un admin, y las
-- resenas se moderan solo con las RPC del panel.
--
-- Que queda:
--   1. Restaurar algo que se reporto por seguridad infantil es de un admin, aunque
--      el reporte ya este cerrado. Un evento y su hilo cuentan como uno, y al borrar
--      el hilo esos reportes pasan al evento tambien si ya estaban cerrados.
--   2. Una persona tiene hasta dos reportes de un contenido: uno por seguridad
--      infantil y otro por cualquier otro motivo. A los 3 se oculta por los demas
--      motivos; los de seguridad infantil ocultan con su propia regla, como hasta
--      ahora, y en esta no suman.
--   3. Con la sesion nadie borra resenas, y un admin escribe y responde las suyas
--      igual que cualquier persona. Moderarlas es cosa de las RPC del panel, que lo
--      anotan en audit_log.
--
-- Que NO cambia: quien oculta, quien cierra un reporte, restaurar lo que se oculto
-- por otro motivo, quien lee, escribe o responde una resena, ni ninguna fila.
--
-- Orden con la app: primero esto. Mientras no entre la app, a un moderador le sigue
-- saliendo el boton y la base le dice que no.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica.
-- Reversion: docs/rollback/20261222170000_restauracion_y_resenas_rollback.sql
-- Prueba: scripts/test-restaurar-y-resenas-sql.ts
-- Idempotente.

SET LOCAL lock_timeout = '5s';

-- Las funciones que cambian son las conocidas. md5 del cuerpo sin retornos de carro: el
-- vigente el 22-dic-2026 y el que deja este archivo.
DO $preflight$
DECLARE
  v record;
  v_cuerpo text;
BEGIN
  IF to_regprocedure('vicino_guard.reporte_con_contenido()') IS NULL THEN
    RAISE EXCEPTION 'falta aplicar 20261222160000_reportes_comprobados';
  END IF;

  FOR v IN
    SELECT * FROM (VALUES
      ('public.moderate_set_content_hidden(text,uuid,boolean)',
       '362a9d17b50c87ac41cd620674f6bb74', '2b82f2ed74a092095309125b2f15f687'),
      ('vicino_guard.hilo_pasa_sus_reportes()',
       'eba0a28c7a61e9dadf26a9fc63814241', '1a1b4f3f90d11859b3ca809131a4774b'),
      ('vicino_guard.reporte_oculta_evento()',
       '7859636c3e317f405ab97ebd67ebf8cb', 'f27b872b866638962100ce30515a3953')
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

  -- Esta puede ser la de 20260912220000 o la de 20261221204500.
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_cuerpo
    FROM pg_proc p
   WHERE p.oid = to_regprocedure('public.auto_hide_on_threshold()');
  IF v_cuerpo IS NULL OR v_cuerpo NOT IN (
    'd68dcec598d7ae99ebea1f93f25d39c8', '44eb0c940641231a4a9c49d44c7ae6a4',
    'c0561f98a3610ac3ce139ce2ed1194f0', '1ceeb4413f3e153afd1b4ac16b817944'
  ) THEN
    RAISE EXCEPTION 'public.auto_hide_on_threshold() no es la conocida (%): parte de su cuerpo vivo y rehaz esta migracion',
      coalesce(v_cuerpo, 'no existe');
  END IF;
END
$preflight$;

-- ---------------------------------------------------------------------------
-- 1. Lo reportado por seguridad infantil lo restaura un admin
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION vicino_guard.reportado_por_seguridad_infantil(p_tipo text, p_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = ''
AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM public.reports r
     WHERE r.reason = 'child_safety'::public.report_reason
       AND (r.target_type, r.target_id) IN (
         SELECT (CASE p_tipo WHEN 'product' THEN 'listing'
                             WHEN 'profile' THEN 'user'
                             ELSE p_tipo END)::public.report_target_type, p_id
         UNION ALL
         SELECT 'community_post'::public.report_target_type, e.post_id
           FROM public.community_events e
          WHERE p_tipo = 'community_event' AND e.id = p_id
         UNION ALL
         SELECT 'community_event'::public.report_target_type, e.id
           FROM public.community_events e
          WHERE p_tipo = 'community_post' AND e.post_id = p_id
       )
  );
$function$;

REVOKE ALL ON FUNCTION vicino_guard.reportado_por_seguridad_infantil(text, uuid)
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION vicino_guard.reportado_por_seguridad_infantil(text, uuid) IS
  'true si ese contenido tiene algun reporte de child_safety, abierto o cerrado. p_tipo es el vocabulario del panel (product, review, message, community_post, community_event, profile). Un evento y la publicacion de su hilo cuentan como uno. La llama moderate_set_content_hidden; ninguna sesion la puede ejecutar.';

-- Cuerpo de 20261221203600, con la regla nueva antes de anotar y el hilo de un evento
-- por moderar_evento.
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
  v_evento uuid;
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
    -- El hilo de un evento, con la llave que toma un reporte del evento.
    SELECT e.id INTO v_evento FROM public.community_events e WHERE e.post_id = p_target_id;
    IF FOUND THEN
      PERFORM 1 WHERE vicino_guard.moderar_evento(v_evento, p_hidden);
    ELSE
      UPDATE public.community_posts SET is_hidden = p_hidden WHERE id = p_target_id;
    END IF;
    v_action := CASE WHEN p_hidden THEN 'hide_community_post' ELSE 'unhide_community_post' END;
    v_audit_target_type := 'community_post';
  ELSIF p_target_type = 'community_event' THEN
    -- Con o sin hilo. Asi, si el evento no existe, falla abajo como los demas.
    PERFORM 1 WHERE vicino_guard.moderar_evento(p_target_id, p_hidden);
    v_action := CASE WHEN p_hidden THEN 'hide_community_event' ELSE 'unhide_community_event' END;
    v_audit_target_type := 'community_event';
  ELSE
    RAISE EXCEPTION 'target_type invalido: %', p_target_type USING ERRCODE = '22023';
  END IF;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'target no encontrado: % %', p_target_type, p_target_id USING ERRCODE = 'P0002';
  END IF;

  -- Con la fila o la llave ya tomada. Un reporte que oculta y entra a la vez espera
  -- por ella y vuelve a ocultar, o ya se guardo y esta consulta lo ve. Si mientras tanto
  -- se borro el hilo, sus reportes ya son del evento.
  IF NOT p_hidden AND NOT v_is_admin
     AND (vicino_guard.reportado_por_seguridad_infantil(p_target_type, p_target_id)
          OR vicino_guard.reportado_por_seguridad_infantil('community_event', v_evento)) THEN
    RAISE EXCEPTION 'forbidden: reportado por seguridad infantil' USING ERRCODE = '42501';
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

COMMENT ON FUNCTION public.moderate_set_content_hidden(text, uuid, boolean) IS
  'Boton ocultar/restaurar del panel de admin. p_target_type es TEXTO y su vocabulario NO es el del enum reports: profile | product | review | message | community_post | community_event (el panel traduce con MODERATION_TARGET). Suspender un perfil y restaurar lo que se reporto por child_safety exigen admin; el resto admite tambien moderator, y nadie modera contenido propio. Versionada por primera vez en 20260912220000; antes solo existia en la base.';

-- Cuerpo de 20261222160000. Pasan los de seguridad infantil en cualquier estado, que
-- son los que mira la regla, y el de una persona solo choca con otro suyo de la misma
-- clase.
CREATE OR REPLACE FUNCTION vicino_guard.hilo_pasa_sus_reportes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_evento uuid;
BEGIN
  -- Si lo que se borra es la comunidad entera, el evento se va detras: sin
  -- comunidad no se pasa nada y los reportes se cierran como siempre.
  SELECT e.id INTO v_evento
    FROM public.community_events e
    JOIN public.communities c ON c.id = e.community_id
   WHERE e.post_id = OLD.id;
  IF NOT FOUND THEN
    RETURN OLD;
  END IF;

  UPDATE public.reports r
     SET target_type = 'community_event'::public.report_target_type,
         target_id   = v_evento
   WHERE r.target_type = 'community_post'::public.report_target_type
     AND r.target_id = OLD.id
     AND r.reason = 'child_safety'::public.report_reason
     AND NOT EXISTS (
       SELECT 1
         FROM public.reports y
        WHERE y.target_type = 'community_event'::public.report_target_type
          AND y.target_id = v_evento
          AND y.reporter_id = r.reporter_id
          AND y.reason = 'child_safety'::public.report_reason
     );

  BEGIN
    UPDATE public.reports r
       SET target_type = 'community_event'::public.report_target_type,
           target_id   = v_evento
     WHERE r.target_type = 'community_post'::public.report_target_type
       AND r.target_id = OLD.id
       AND r.reason <> 'child_safety'::public.report_reason
       AND r.status IN ('pending'::public.report_status, 'reviewed'::public.report_status)
       AND NOT EXISTS (
         SELECT 1
           FROM public.reports y
          WHERE y.target_type = 'community_event'::public.report_target_type
            AND y.target_id = v_evento
            AND y.reporter_id = r.reporter_id
            AND y.reason <> 'child_safety'::public.report_reason
       );
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'no se pudieron pasar al evento los reportes de la publicacion %: %', OLD.id, SQLERRM;
  END;

  -- El ocultado automatico cuenta al llegar un reporte, y estos no llegaron: cambiaron
  -- de sitio. La marca no se pone con moderar_evento, que tocaria la publicacion que
  -- se esta borrando; el orden de candados es el mismo, publicacion y evento.
  BEGIN
    UPDATE public.community_events e
       SET oculto_por_moderacion = true
     WHERE e.id = v_evento
       AND NOT e.oculto_por_moderacion
       AND (SELECT count(DISTINCT r.reporter_id)
              FROM public.reports r
             WHERE r.target_type = 'community_event'::public.report_target_type
               AND r.target_id = v_evento
               AND r.reason <> 'child_safety'::public.report_reason
               AND r.status IN ('pending'::public.report_status, 'reviewed'::public.report_status)) >= 3;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'no se pudieron contar los reportes del evento %: %', v_evento, SQLERRM;
  END;
  RETURN OLD;
END;
$function$;

COMMENT ON FUNCTION vicino_guard.hilo_pasa_sus_reportes() IS
  'Antes de borrar una publicacion de muro (trigger hilo_pasa_sus_reportes). Si es el hilo de un evento, pasan a apuntar al evento sus reportes de child_safety, en cualquier estado, y los demas pendientes o en revision, salvo que esa persona ya tenga alli uno de la misma clase; si asi junta 3 abiertos por los demas motivos, el evento se oculta. Un fallo solo avisa, salvo al pasar los de child_safety: entonces la publicacion no se borra.';

-- ---------------------------------------------------------------------------
-- 2. Un reporte por persona y contenido, y otro si es por seguridad infantil
-- ---------------------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS reports_reporter_target_child_safety_unique
  ON public.reports (reporter_id, target_type, target_id, (reason = 'child_safety'::public.report_reason));
ALTER TABLE public.reports DROP CONSTRAINT IF EXISTS reports_reporter_target_unique;

-- Las dos que ocultan a los 3 cuentan los de los demas motivos, uno por persona. Se
-- cambia solo esa linea del cuerpo vivo, que en la primera puede ser cualquiera de los
-- dos que admite el preflight.
DO $recuento$
DECLARE
  v record;
BEGIN
  FOR v IN
    SELECT * FROM (VALUES
      ('public.auto_hide_on_threshold()',
       'COUNT(*) INTO cnt',
       'COUNT(*) FILTER (WHERE reason <> ''child_safety''::report_reason) INTO cnt'),
      ('vicino_guard.reporte_oculta_evento()',
       'count(*) >= 3 INTO v_ocultar',
       'count(*) FILTER (WHERE r.reason <> ''child_safety''::public.report_reason) >= 3 INTO v_ocultar')
    ) AS t (firma, todos, los_demas)
  LOOP
    EXECUTE replace(pg_get_functiondef(v.firma::regprocedure), v.todos, v.los_demas);
  END LOOP;
END
$recuento$;

-- ---------------------------------------------------------------------------
-- 3. Las resenas se moderan con las RPC del panel
-- ---------------------------------------------------------------------------
-- Ninguna pantalla borra resenas con la sesion: la baja de cuenta lo hace desde
-- delete_user_data. Sin la politica el equipo las sigue leyendo todas, ocultas
-- incluidas, por block_aware_reviews_select.
REVOKE DELETE ON public.reviews FROM PUBLIC, anon, authenticated;
DROP POLICY IF EXISTS "Admin can manage reviews" ON public.reviews;

-- ---------------------------------------------------------------------------
-- Comprobacion: si algo no cuadra, se deshace todo
-- ---------------------------------------------------------------------------
DO $verify$
DECLARE
  v_firma text;
  v_rol text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger tg
     WHERE tg.tgrelid = 'public.community_posts'::regclass AND tg.tgname = 'hilo_pasa_sus_reportes'
       AND tg.tgfoid = 'vicino_guard.hilo_pasa_sus_reportes()'::regprocedure AND tg.tgenabled = 'O'
  ) THEN
    RAISE EXCEPTION 'falta el disparador hilo_pasa_sus_reportes en community_posts';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_constraint
              WHERE conrelid = 'public.reports'::regclass AND conname = 'reports_reporter_target_unique')
     OR NOT EXISTS (SELECT 1 FROM pg_index i
                     WHERE i.indexrelid = to_regclass('public.reports_reporter_target_child_safety_unique')
                       AND i.indrelid = 'public.reports'::regclass AND i.indisunique AND i.indisvalid) THEN
    RAISE EXCEPTION 'la regla de un reporte por persona y clase no quedo como se espera';
  END IF;
  IF strpos((SELECT prosrc FROM pg_proc WHERE oid = 'public.auto_hide_on_threshold()'::regprocedure),
            'COUNT(*) FILTER (WHERE reason <> ''child_safety''::report_reason) INTO cnt') = 0
     OR strpos((SELECT prosrc FROM pg_proc WHERE oid = 'vicino_guard.reporte_oculta_evento()'::regprocedure),
               'count(*) FILTER (WHERE r.reason <> ''child_safety''::public.report_reason) >= 3 INTO v_ocultar') = 0 THEN
    RAISE EXCEPTION 'el ocultado a los 3 no quedo contando los demas motivos';
  END IF;

  FOREACH v_rol IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    FOREACH v_firma IN ARRAY ARRAY[
      'vicino_guard.reportado_por_seguridad_infantil(text,uuid)',
      'vicino_guard.hilo_pasa_sus_reportes()'
    ] LOOP
      IF has_function_privilege(v_rol, v_firma, 'EXECUTE') THEN
        RAISE EXCEPTION '% puede ejecutar %', v_rol, v_firma;
      END IF;
    END LOOP;
  END LOOP;

  v_firma := 'public.moderate_set_content_hidden(text,uuid,boolean)';
  IF NOT (SELECT p.prosecdef FROM pg_proc p WHERE p.oid = v_firma::regprocedure)
     OR NOT has_function_privilege('authenticated', v_firma, 'EXECUTE')
     OR has_function_privilege('anon', v_firma, 'EXECUTE') THEN
    RAISE EXCEPTION '% no quedo con los permisos que tenia', v_firma;
  END IF;

  -- Resenas: nadie las borra con la sesion, y escribir, responder y leer siguen.
  IF has_table_privilege('authenticated', 'public.reviews', 'DELETE')
     OR has_table_privilege('anon', 'public.reviews', 'DELETE') THEN
    RAISE EXCEPTION 'una sesion todavia puede borrar resenas';
  END IF;
  IF NOT (has_column_privilege('authenticated', 'public.reviews', 'rating', 'INSERT')
          AND has_column_privilege('authenticated', 'public.reviews', 'respuesta', 'UPDATE')) THEN
    RAISE EXCEPTION 'se quito de mas: no se podria escribir o responder una resena';
  END IF;
  IF (SELECT array_agg(p.polname::text ORDER BY p.polname::text COLLATE "C")
        FROM pg_policy p WHERE p.polrelid = 'public.reviews'::regclass)
     IS DISTINCT FROM ARRAY['Participants can create reviews on completed sales',
                            'Reviewed user can respond',
                            'block_aware_reviews_select'] THEN
    RAISE EXCEPTION 'las politicas de reviews no son las tres que se esperaban';
  END IF;
END
$verify$;
