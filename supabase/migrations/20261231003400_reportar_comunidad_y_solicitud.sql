-- Reportar una comunidad entera (su nombre, su foto o su propósito) y una solicitud.
--
--   vicino_guard.reporte_con_contenido      los dos tipos nuevos se pueden reportar; nadie reporta lo suyo
--   vicino_guard.contenido_es_de            quien dirige la comunidad o hizo la solicitud no decide sobre ella
--   vicino_guard.lo_decide_un_admin         lo de seguridad infantil lo cierra un admin, como en lo demás
--   public.moderate_set_content_hidden      ocultar y restaurar una comunidad; cerrar una solicitud
--   public.moderate_resolve_report_atomic   resolver con esa misma acción
--   vicino_guard.solicitud_cerrada_por_el_equipo   lo que cerró el equipo no lo reabre quien la hizo
--
-- Una comunidad nunca se oculta sola, ni por número de reportes ni por su motivo: lo decide una persona del equipo. Una
-- solicitud tampoco se cierra sola. auto_hide_on_threshold no tiene rama para ellas, y handle_child_safety_report solo las
-- pone en la lista crítica. El aviso por correo y el ritmo de reportes ya valían para cualquier tipo.
--
-- Qué NO cambia: lo que hacen estas funciones con los tipos de antes, sus permisos, ni ninguna fila.
--
-- ORDEN: después de 20261231003300, que crea los dos valores (en otra transacción), y antes de la web. La web anterior no
-- manda estos tipos y funciona igual. En la web nueva sin esta migración, reportar una comunidad o una solicitud contesta
-- que no se pudo; lo demás sigue igual.
-- Se puede repetir. Sin BEGIN/COMMIT: la transacción la pone quien la aplica.
-- Reversión: docs/rollback/20261231003400_reportar_comunidad_y_solicitud_rollback.sql
-- Prueba: scripts/test-reportar-comunidad-y-solicitud-sql.ts

SET LOCAL lock_timeout = '5s';

-- FRENO. Están los dos tipos, y cada función es la conocida: la vigente o la de este archivo.
DO $freno$
DECLARE
  v record;
  v_md5 text;
BEGIN
  IF (SELECT count(*) FROM pg_catalog.pg_enum e
       WHERE e.enumtypid = 'public.report_target_type'::regtype AND e.enumlabel IN ('community', 'purchase_request')) <> 2 THEN
    RAISE EXCEPTION 'FRENO: falta 20261231003300. No se aplica nada.';
  END IF;
  FOR v IN
    SELECT * FROM (VALUES
      ('vicino_guard.contenido_es_de(uuid,text,uuid)', 'b5db3185b1625e6f685b9f2e4fbc2476', 'ffff5e520b83d81a46ce87463242e465'),
      ('vicino_guard.reporte_con_contenido()', 'b15ba01feb4a2bc32203e6384cf62d60', '00c2927c8d26faf93f5d562782ed6452'),
      ('public.moderate_set_content_hidden(text,uuid,boolean)', '2b82f2ed74a092095309125b2f15f687', '9ba9404dbcb4603d36b7e9a35dcb35fe'),
      ('public.moderate_resolve_report_atomic(uuid,text,boolean,text)', 'd8c2d9b991eed05c17d244cbb2b6e359', 'bd9ad6e19f1dce1d8d7edbdb652d657c'),
      ('vicino_guard.lo_decide_un_admin(text,uuid)', '4353370df05210643f3f44340497093c', '207aef52fddc8819dea0c0a008322cc4'),
      ('vicino_guard.solicitud_cerrada_por_el_equipo()', NULL, '07dde0377d711406d8daf0e88d6fcd14')
    ) AS t (firma, vigente, nueva)
  LOOP
    v_md5 := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure(v.firma));
    IF v_md5 IS DISTINCT FROM v.vigente AND v_md5 IS DISTINCT FROM v.nueva THEN
      RAISE EXCEPTION 'FRENO: % no es la conocida (md5 %). No se aplica nada.', v.firma, coalesce(v_md5, 'no existe');
    END IF;
  END LOOP;
END
$freno$;

-- Cuerpo de 20261221203600, con los dos tipos.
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
    WHEN 'community' THEN
      -- De quien la dirige: quien la administra y quien modera en ella.
      RETURN EXISTS (SELECT 1 FROM public.communities c
                      WHERE c.id = p_id
                        AND (c.owner_id = p_persona
                             OR EXISTS (SELECT 1 FROM public.community_members m
                                         WHERE m.community_id = c.id AND m.user_id = p_persona
                                           AND m.left_at IS NULL AND m.role IN ('owner', 'moderator'))));
    WHEN 'purchase_request' THEN
      RETURN EXISTS (SELECT 1 FROM public.purchase_requests x
                      WHERE x.id = p_id AND x.buyer_id = p_persona);
    WHEN 'profile', 'user' THEN
      RETURN coalesce(p_id = p_persona, false);
    ELSE
      RAISE EXCEPTION 'target_type invalido: %', p_tipo USING ERRCODE = '22023';
  END CASE;
END;
$function$;

COMMENT ON FUNCTION vicino_guard.contenido_es_de(uuid, text, uuid) IS
  'true si el contenido es de esa persona: anuncio, resena que escribio o recibio, mensaje, publicacion o evento de comunidad (y el hilo de su evento), comunidad que dirige, solicitud que hizo o su propia cuenta. La llaman las RPC de moderacion para que nadie modere lo suyo; ninguna sesion la puede ejecutar. Un tipo sin rama da 22023: un tipo moderable nuevo se anade aqui.';

-- Cuerpo de 20261223140000, con los dos tipos.
CREATE OR REPLACE FUNCTION vicino_guard.reporte_con_contenido()
 RETURNS trigger
 LANGUAGE plpgsql
 VOLATILE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_autor uuid;
BEGIN
  -- A nombre de otra persona lo rechaza la politica de reports, que se evalua
  -- despues.
  IF auth.uid() IS NULL OR NEW.reporter_id IS DISTINCT FROM auth.uid() THEN
    RETURN NEW;
  END IF;

  -- No se mira si quien reporta lo ve ahora. Con KEY SHARE, quien lo quiera borrar
  -- espera a que el reporte quede guardado y ya lo encuentra. Una resena es de quien
  -- la escribio: quien la recibio la puede reportar.
  CASE NEW.target_type::text
    WHEN 'listing' THEN
      SELECT x.creador_id INTO v_autor
        FROM public.products_services x WHERE x.id = NEW.target_id FOR KEY SHARE;
    WHEN 'user' THEN
      SELECT x.id INTO v_autor
        FROM public.profiles x WHERE x.id = NEW.target_id FOR KEY SHARE;
    WHEN 'review' THEN
      SELECT x.reviewer_id INTO v_autor
        FROM public.reviews x WHERE x.id = NEW.target_id FOR KEY SHARE;
    WHEN 'message' THEN
      SELECT x.autor_id INTO v_autor
        FROM public.messages x
        JOIN public.chats c ON c.id = x.chat_id
       WHERE x.id = NEW.target_id
         AND NEW.reporter_id IN (c.comprador_id, c.vendedor_id)
         FOR KEY SHARE OF x;
    WHEN 'community_post' THEN
      SELECT x.author_id INTO v_autor
        FROM public.community_posts x
       WHERE x.id = NEW.target_id AND x.eliminada_at IS NULL FOR KEY SHARE;
    WHEN 'community_event' THEN
      -- Su fila no se toma: quien lo edita la pide despues de la llave de mando, y
      -- ocultarlo pide esa llave mas adelante. Tampoco se borra suelto: se va con su
      -- comunidad.
      SELECT x.creado_por INTO v_autor
        FROM public.community_events x WHERE x.id = NEW.target_id;
    WHEN 'community' THEN
      -- Entera: su nombre, su foto o su proposito.
      SELECT x.owner_id INTO v_autor
        FROM public.communities x
       WHERE x.id = NEW.target_id AND x.archived_at IS NULL FOR KEY SHARE;
    WHEN 'purchase_request' THEN
      SELECT x.buyer_id INTO v_autor
        FROM public.purchase_requests x WHERE x.id = NEW.target_id FOR KEY SHARE;
    ELSE
      RAISE EXCEPTION 'target_type sin regla: %', NEW.target_type USING ERRCODE = '22023';
  END CASE;

  -- PostgREST convierte PT404 y PT403 en ese status, y /api/reports muestra
  -- estos textos.
  IF NOT FOUND THEN
    RAISE EXCEPTION 'El contenido reportado no existe o fue eliminado.' USING ERRCODE = 'PT404';
  END IF;
  IF v_autor = NEW.reporter_id THEN
    RAISE EXCEPTION 'No puedes reportar tu propio contenido.' USING ERRCODE = 'PT403';
  END IF;

  RETURN NEW;
END;
$function$;

-- Cuerpo de 20261223150000, con los dos tipos.
CREATE OR REPLACE FUNCTION vicino_guard.lo_decide_un_admin(p_tipo text, p_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = ''
AS $function$
  SELECT CASE p_tipo
           WHEN 'listing' THEN
             EXISTS (SELECT 1 FROM public.products_services x WHERE x.id = p_id AND x.is_hidden)
           WHEN 'review' THEN
             EXISTS (SELECT 1 FROM public.reviews x WHERE x.id = p_id AND x.is_hidden)
           WHEN 'message' THEN
             EXISTS (SELECT 1 FROM public.messages x WHERE x.id = p_id AND x.is_hidden)
           WHEN 'community_post' THEN
             EXISTS (SELECT 1 FROM public.community_posts x WHERE x.id = p_id AND x.is_hidden)
           WHEN 'community_event' THEN
             EXISTS (SELECT 1 FROM public.community_events x WHERE x.id = p_id AND x.oculto_por_moderacion)
           WHEN 'community' THEN
             EXISTS (SELECT 1 FROM public.communities x WHERE x.id = p_id AND x.is_hidden)
           WHEN 'purchase_request' THEN
             EXISTS (SELECT 1 FROM public.purchase_requests x
                      WHERE x.id = p_id AND x.status <> 'open'::public.request_status)
           ELSE false
         END
     AND vicino_guard.reportado_por_seguridad_infantil(p_tipo, p_id);
$function$;

-- Cuerpo de 20261222170000, con los dos tipos.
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
  ELSIF p_target_type = 'community' THEN
    -- La comunidad entera: con esta marca nadie ve su muro ni sus eventos.
    UPDATE public.communities SET is_hidden = p_hidden WHERE id = p_target_id;
    v_action := CASE WHEN p_hidden THEN 'hide_community' ELSE 'unhide_community' END;
    v_audit_target_type := 'community';
  ELSIF p_target_type = 'purchase_request' THEN
    -- Una solicitud no se oculta: se cierra, y sale de las listas. No se vuelve a abrir.
    IF p_hidden IS NOT TRUE THEN
      RAISE EXCEPTION 'una solicitud cerrada no se vuelve a abrir' USING ERRCODE = '22023';
    END IF;
    UPDATE public.purchase_requests SET status = 'closed'::public.request_status WHERE id = p_target_id;
    v_action := 'close_request';
    v_audit_target_type := 'purchase_request';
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
  'Boton ocultar/restaurar del panel de admin. p_target_type es TEXTO y su vocabulario NO es el del enum reports: profile | product | review | message | community_post | community_event | community | purchase_request (el panel traduce con MODERATION_TARGET). Suspender un perfil y restaurar lo que se reporto por child_safety exigen admin; el resto admite tambien moderator, y nadie modera contenido propio. Una solicitud no se oculta: se cierra, y no se vuelve a abrir. Versionada por primera vez en 20260912220000; antes solo existia en la base.';

-- Cuerpo de 20261229001200, con los dos tipos.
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
  v_estado public.report_status;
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

  SELECT target_type, target_id, status
    INTO v_target_type, v_target_id, v_estado
    FROM public.reports
   WHERE id = p_report_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'reporte no encontrado' USING ERRCODE = 'P0002';
  END IF;

  -- Con la fila tomada: quien llega a la vez espera y lee lo que ya se decidió. PostgREST lo contesta como un 409.
  IF v_estado NOT IN ('pending'::public.report_status, 'reviewed'::public.report_status) THEN
    RAISE EXCEPTION 'reporte ya decidido' USING ERRCODE = 'PT409';
  END IF;

  IF vicino_guard.contenido_es_de(v_actor, v_target_type::text, v_target_id) THEN
    RAISE EXCEPTION 'forbidden: contenido propio' USING ERRCODE = '42501';
  END IF;

  -- Antes de ocultar: lo que sigue a la vista lo puede ocultar y cerrar todo el equipo.
  IF NOT v_is_admin AND vicino_guard.lo_decide_un_admin(v_target_type::text, v_target_id) THEN
    RAISE EXCEPTION 'forbidden: reportado por seguridad infantil' USING ERRCODE = '42501';
  END IF;

  IF p_status = 'resolved' AND v_hide THEN
    v_mod_target := CASE v_target_type::text
      WHEN 'listing' THEN 'product'
      WHEN 'user' THEN 'profile'
      WHEN 'review' THEN 'review'
      WHEN 'message' THEN 'message'
      WHEN 'community_post' THEN 'community_post'
      WHEN 'community_event' THEN 'community_event'
      WHEN 'community' THEN 'community'
      WHEN 'purchase_request' THEN 'purchase_request'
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

-- Lo que cerró el equipo se queda cerrado. Nada de la app vuelve a abrir una solicitud.
CREATE OR REPLACE FUNCTION vicino_guard.solicitud_cerrada_por_el_equipo()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF EXISTS (SELECT 1 FROM public.audit_log a
              WHERE a.target_id = NEW.id::text AND a.target_type = 'purchase_request'
                AND a.action = 'close_request') THEN
    RAISE EXCEPTION 'El equipo de VICINO cerró esta solicitud.' USING ERRCODE = 'PT403';
  END IF;
  RETURN NEW;
END;
$function$;

COMMENT ON FUNCTION vicino_guard.solicitud_cerrada_por_el_equipo() IS
  'Disparador de purchase_requests: si la cerro el equipo de moderacion (close_request en audit_log), no se vuelve a abrir. No es RPC.';

REVOKE ALL ON FUNCTION vicino_guard.solicitud_cerrada_por_el_equipo() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE TRIGGER trg_solicitud_cerrada_por_el_equipo
  BEFORE UPDATE OF status ON public.purchase_requests
  FOR EACH ROW
  WHEN (NEW.status = 'open'::public.request_status AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION vicino_guard.solicitud_cerrada_por_el_equipo();

DO $verifica$
DECLARE
  v record;
BEGIN
  FOR v IN
    SELECT * FROM (VALUES
      ('vicino_guard.contenido_es_de(uuid,text,uuid)', 'ffff5e520b83d81a46ce87463242e465', false),
      ('vicino_guard.reporte_con_contenido()', '00c2927c8d26faf93f5d562782ed6452', false),
      ('public.moderate_set_content_hidden(text,uuid,boolean)', '9ba9404dbcb4603d36b7e9a35dcb35fe', true),
      ('public.moderate_resolve_report_atomic(uuid,text,boolean,text)', 'bd9ad6e19f1dce1d8d7edbdb652d657c', true),
      ('vicino_guard.lo_decide_un_admin(text,uuid)', '207aef52fddc8819dea0c0a008322cc4', false),
      ('vicino_guard.solicitud_cerrada_por_el_equipo()', '07dde0377d711406d8daf0e88d6fcd14', false)
    ) AS t (firma, nueva, del_panel)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                    WHERE p.oid = v.firma::regprocedure AND md5(replace(p.prosrc, chr(13), '')) = v.nueva)
       OR has_function_privilege('anon', v.firma, 'EXECUTE')
       OR has_function_privilege('authenticated', v.firma, 'EXECUTE') IS DISTINCT FROM v.del_panel THEN
      RAISE EXCEPTION '% no quedó como debe', v.firma;
    END IF;
  END LOOP;
END
$verifica$;

NOTIFY pgrst, 'reload schema';
