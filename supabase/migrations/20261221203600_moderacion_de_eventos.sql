-- Eventos de comunidad: se reportan, se ocultan y se restauran por su id.
--
-- Un evento puede no tener publicacion en el muro (decision D3 de
-- openspec/changes/2026-12-06-comunidades-organizadores: borrar el hilo no
-- cancela el evento), asi que se modera por el evento y no solo por su hilo.
-- Las dos puertas dejan lo mismo: ocultar el evento oculta su hilo, y ocultar
-- el hilo sigue ocultando el evento (20261214120000, seccion 1.14).
--
-- Que queda:
--   1. moderate_set_content_hidden y moderate_resolve_report_atomic aceptan
--      'community_event', con la misma bitacora que los demas tipos.
--   2. Un evento lo reporta quien lo puede ver (detalle_evento).
--   3. Se oculta solo con las reglas de una publicacion: a los 3 reportes
--      abiertos de personas distintas, o al primero de seguridad infantil, con
--      el mismo tope de 3 por cuenta en 24 horas. El tope cuenta por
--      reports.created_at, que pone la base (20261221190500).
--   4. Nadie del equipo modera un evento que creo o cuyo hilo escribio, ni por
--      el evento ni por el hilo.
--   5. Al borrar el hilo, sus reportes abiertos pasan al evento, que sigue ahi.
--      Si esa persona ya habia reportado el evento, o si se borra la comunidad
--      entera, el del hilo se cierra como siempre.
--
-- Que NO cambia: quien ve un evento, crearlo, editarlo, cancelarlo ni asistir;
-- los reportes de los demas tipos; ninguna fila.
--
-- ORDEN DE CANDADOS (cabecera de 20261214120000). moderar_evento toma
-- comunidad:mando:<comunidad>, como editar y cancelar, despues la publicacion
-- del hilo y al final el evento, y escribe la fila del evento una sola vez.
--
-- Orden: 20261221201500, 20261221203500, esta y despues la app. La app anterior
-- no conoce el tipo nuevo y sigue igual. Entre la segunda y esta nadie puede
-- reportar un evento: la politica solo admite los tipos que tienen regla.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica.
-- Reversion: docs/rollback/20261221203600_moderacion_de_eventos_rollback.sql
-- Prueba: scripts/test-moderacion-de-eventos-sql.ts
-- Idempotente.

SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 0. Estan las dos migraciones anteriores, y las funciones son las conocidas
-- ---------------------------------------------------------------------------
DO $preflight$
DECLARE
  v record;
  v_cuerpo text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_enum e
     WHERE e.enumtypid = to_regtype('public.report_target_type')
       AND e.enumlabel = 'community_event'
  ) THEN
    RAISE EXCEPTION 'falta el tipo community_event: aplica antes 20261221203500_reports_tipo_evento';
  END IF;

  -- md5 del cuerpo sin retornos de carro: el que deja 20261221201500 y el de este archivo.
  FOR v IN
    SELECT * FROM (VALUES
      ('public.moderate_set_content_hidden(text,uuid,boolean)',
       'dea9de6d73e268f671888f1557ab965c', '362a9d17b50c87ac41cd620674f6bb74'),
      ('public.moderate_resolve_report_atomic(uuid,text,boolean,text)',
       '63e20f9afab44781dfc336ec6a3b072f', '2c1c74d046dbd5c139e2377102192d06'),
      ('vicino_guard.contenido_es_de(uuid,text,uuid)',
       '125ff74c158b152aa669303a151b6f29', 'b5db3185b1625e6f685b9f2e4fbc2476'),
      ('vicino_guard.moderar_evento(uuid,boolean)',
       NULL, '4fa9c7df3c1954584c33bcff52b5f3b2'),
      ('vicino_guard.puedo_ver_evento(uuid)',
       NULL, '983eccec45b148c46cf64c3b21eeb432'),
      ('vicino_guard.reporte_oculta_evento()',
       NULL, '7859636c3e317f405ab97ebd67ebf8cb'),
      ('vicino_guard.hilo_pasa_sus_reportes()',
       NULL, 'af5c09177c0728bbb5e284abed1dd373')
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
-- 1. Ocultar o restaurar un evento. Devuelve false si no existe
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION vicino_guard.moderar_evento(p_evento uuid, p_oculto boolean)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
  v_comunidad uuid;
  v_hilo uuid;
BEGIN
  SELECT e.community_id INTO v_comunidad
    FROM public.community_events e
   WHERE e.id = p_evento;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('comunidad:mando:' || v_comunidad::text, 0));

  -- El hilo se lee ya con la llave: editar el evento puede abrir uno.
  SELECT e.post_id INTO v_hilo
    FROM public.community_events e
   WHERE e.id = p_evento;
  IF v_hilo IS NOT NULL THEN
    UPDATE public.community_posts p
       SET is_hidden = p_oculto
     WHERE p.id = v_hilo
       AND p.is_hidden IS DISTINCT FROM p_oculto;
  END IF;

  -- Si habia hilo, su trigger ya dejo la marca y aqui no queda nada que escribir.
  UPDATE public.community_events e
     SET oculto_por_moderacion = p_oculto
   WHERE e.id = p_evento
     AND e.oculto_por_moderacion IS DISTINCT FROM p_oculto;
  RETURN true;
END;
$function$;

REVOKE ALL ON FUNCTION vicino_guard.moderar_evento(uuid, boolean)
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION vicino_guard.moderar_evento(uuid, boolean) IS
  'Pone o quita la marca de moderacion de un evento y, si tiene hilo, la de su publicacion. No comprueba permisos ni anota: lo hacen moderate_set_content_hidden y el trigger trg_reports_oculta_evento, que son quienes la llaman. Toma comunidad:mando:<comunidad>, luego la publicacion y luego el evento. Ninguna sesion la puede ejecutar.';

-- ---------------------------------------------------------------------------
-- 2. El panel: de quien es, ocultar o restaurar, y resolver un reporte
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
      -- Si es el hilo de un evento, tambien de quien creo el evento.
      RETURN EXISTS (SELECT 1 FROM public.community_posts x
                       LEFT JOIN public.community_events e ON e.post_id = x.id
                      WHERE x.id = p_id AND p_persona IN (x.author_id, e.creado_por));
    WHEN 'community_event' THEN
      -- De quien lo creo y de quien escribio su hilo: editar un evento que se
      -- quedo sin hilo abre otro a nombre de quien edita.
      RETURN EXISTS (SELECT 1 FROM public.community_events e
                       LEFT JOIN public.community_posts x ON x.id = e.post_id
                      WHERE e.id = p_id AND p_persona IN (e.creado_por, x.author_id));
    WHEN 'profile', 'user' THEN
      RETURN coalesce(p_id = p_persona, false);
    ELSE
      RAISE EXCEPTION 'target_type invalido: %', p_tipo USING ERRCODE = '22023';
  END CASE;
END;
$function$;

COMMENT ON FUNCTION vicino_guard.contenido_es_de(uuid, text, uuid) IS
  'true si el contenido es de esa persona: anuncio, resena que escribio o recibio, mensaje, publicacion o evento de comunidad (y el hilo de su evento) o su propia cuenta. La llaman las RPC de moderacion para que nadie modere lo suyo; ninguna sesion la puede ejecutar. Un tipo sin rama da 22023: un tipo moderable nuevo se anade aqui.';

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
  'Boton ocultar/restaurar del panel de admin. p_target_type es TEXTO y su vocabulario NO es el del enum reports: profile | product | review | message | community_post | community_event (el panel traduce con MODERATION_TARGET). Suspender un perfil exige admin; el resto admite tambien moderator, y nadie modera contenido propio. Versionada por primera vez en 20260912220000; antes solo existia en la base.';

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

comment on column public.community_events.oculto_por_moderacion is
  'true mientras la moderacion tenga oculto el evento, por si mismo o por su hilo. Lo escriben vicino_guard.moderar_evento (el panel y el ocultado automatico) y el trigger evento_sigue_moderacion_del_hilo (1.14), que copia community_posts.is_hidden del hilo al ocultarlo o restaurarlo. Borrar el hilo no lo toca: si se oculto y despues se borro, el evento sigue oculto. Con true, ninguna lectura ni la vista previa lo muestran, tampoco al mando; cancelarlo sigue funcionando.';

-- ---------------------------------------------------------------------------
-- 3. Quien puede reportar un evento: quien lo ve
-- ---------------------------------------------------------------------------
-- La politica llama a esta funcion y no a detalle_evento: una politica depende
-- de las funciones que nombra, y detalle_evento no se podria rehacer con otras
-- columnas sin tocar antes la politica.
CREATE OR REPLACE FUNCTION vicino_guard.puedo_ver_evento(p_evento uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = ''
AS $function$
  SELECT EXISTS (SELECT 1 FROM public.detalle_evento(p_evento));
$function$;

REVOKE ALL ON FUNCTION vicino_guard.puedo_ver_evento(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION vicino_guard.puedo_ver_evento(uuid) TO authenticated;

COMMENT ON FUNCTION vicino_guard.puedo_ver_evento(uuid) IS
  'true si detalle_evento le devuelve ese evento a quien tiene la sesion. La usa la politica users_can_create_reports: un evento lo reporta quien lo puede ver.';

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
      OR (
        target_type = 'community_event'
        AND vicino_guard.puedo_ver_evento(target_id)
      )
    )
  );

-- ---------------------------------------------------------------------------
-- 4. Ocultado automatico, con las reglas de auto_hide_on_threshold y
--    handle_child_safety_report, que no conocen los eventos
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION vicino_guard.reporte_oculta_evento()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_ocultar boolean;
BEGIN
  IF NEW.reason = 'child_safety'::public.report_reason THEN
    SELECT count(*) < 3 INTO v_ocultar
      FROM public.reports r
     WHERE r.reporter_id = NEW.reporter_id
       AND r.reason = 'child_safety'::public.report_reason
       AND r.created_at > now() - interval '24 hours'
       AND r.id <> NEW.id;
  ELSE
    SELECT count(*) >= 3 INTO v_ocultar
      FROM public.reports r
     WHERE r.target_type = NEW.target_type
       AND r.target_id = NEW.target_id
       AND r.reporter_id IS NOT NULL
       AND r.status IN ('pending'::public.report_status, 'reviewed'::public.report_status);
  END IF;

  IF v_ocultar THEN
    PERFORM vicino_guard.moderar_evento(NEW.target_id, true);
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION vicino_guard.reporte_oculta_evento()
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION vicino_guard.reporte_oculta_evento() IS
  'AFTER INSERT en reports, solo para community_event (trigger trg_reports_oculta_evento). Oculta el evento a los 3 reportes abiertos con persona, o con uno de child_safety si esa cuenta lleva menos de 3 en 24 horas. La cola critica la sigue llenando handle_child_safety_report.';

CREATE OR REPLACE TRIGGER trg_reports_oculta_evento
  AFTER INSERT ON public.reports
  FOR EACH ROW
  WHEN (NEW.target_type = 'community_event'::public.report_target_type)
  EXECUTE FUNCTION vicino_guard.reporte_oculta_evento();

-- ---------------------------------------------------------------------------
-- 5. Al borrar el hilo, sus reportes abiertos pasan al evento
-- ---------------------------------------------------------------------------
-- BEFORE: despues, la FK ya dejo el evento sin hilo y publicacion_cierra_sus_reportes
-- cierra lo que quede. Los hilos nunca son comentarios, de ahi el WHEN.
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
  IF FOUND THEN
    UPDATE public.reports r
       SET target_type = 'community_event'::public.report_target_type,
           target_id   = v_evento
     WHERE r.target_type = 'community_post'::public.report_target_type
       AND r.target_id = OLD.id
       AND r.status IN ('pending'::public.report_status, 'reviewed'::public.report_status)
       AND NOT EXISTS (
         SELECT 1
           FROM public.reports y
          WHERE y.target_type = 'community_event'::public.report_target_type
            AND y.target_id = v_evento
            AND y.reporter_id = r.reporter_id
       );
  END IF;
  RETURN OLD;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'no se pudieron pasar al evento los reportes de la publicacion %: %', OLD.id, SQLERRM;
  RETURN OLD;
END;
$function$;

REVOKE ALL ON FUNCTION vicino_guard.hilo_pasa_sus_reportes()
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION vicino_guard.hilo_pasa_sus_reportes() IS
  'BEFORE DELETE en community_posts, solo publicaciones de muro (trigger hilo_pasa_sus_reportes). Si es el hilo de un evento, sus reportes pendientes o en revision pasan a apuntar al evento, salvo que esa persona ya lo hubiera reportado. Un fallo solo avisa: borrar la publicacion no depende de esto.';

CREATE OR REPLACE TRIGGER hilo_pasa_sus_reportes
  BEFORE DELETE ON public.community_posts
  FOR EACH ROW
  WHEN (OLD.parent_post_id IS NULL)
  EXECUTE FUNCTION vicino_guard.hilo_pasa_sus_reportes();

-- ---------------------------------------------------------------------------
-- 6. Comprobar que sirvio. Si algo no cuajo, revienta y se deshace todo
-- ---------------------------------------------------------------------------
DO $verify$
DECLARE
  v_firma text;
  v_rol text;
BEGIN
  FOREACH v_firma IN ARRAY ARRAY[
    'public.moderate_set_content_hidden(text,uuid,boolean)',
    'public.moderate_resolve_report_atomic(uuid,text,boolean,text)'
  ] LOOP
    IF NOT (SELECT p.prosecdef FROM pg_proc p WHERE p.oid = v_firma::regprocedure)
       OR NOT has_function_privilege('authenticated', v_firma, 'EXECUTE')
       OR has_function_privilege('anon', v_firma, 'EXECUTE') THEN
      RAISE EXCEPTION '% no quedo con los permisos que tenia', v_firma;
    END IF;
  END LOOP;

  FOREACH v_rol IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    FOREACH v_firma IN ARRAY ARRAY[
      'vicino_guard.contenido_es_de(uuid,text,uuid)',
      'vicino_guard.moderar_evento(uuid,boolean)',
      'vicino_guard.reporte_oculta_evento()',
      'vicino_guard.hilo_pasa_sus_reportes()'
    ] LOOP
      IF has_function_privilege(v_rol, v_firma, 'EXECUTE') THEN
        RAISE EXCEPTION '% puede ejecutar %', v_rol, v_firma;
      END IF;
    END LOOP;
  END LOOP;

  -- La politica corre con la sesion de quien reporta.
  IF NOT (has_schema_privilege('authenticated', 'vicino_guard', 'USAGE')
          AND has_function_privilege('authenticated', 'vicino_guard.puedo_ver_evento(uuid)', 'EXECUTE')
          AND has_function_privilege('authenticated', 'public.detalle_evento(uuid)', 'EXECUTE')) THEN
    RAISE EXCEPTION 'authenticated no puede comprobar si ve un evento: nadie podria reportarlo';
  END IF;
  IF has_function_privilege('anon', 'vicino_guard.puedo_ver_evento(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon puede ejecutar vicino_guard.puedo_ver_evento';
  END IF;
END
$verify$;
