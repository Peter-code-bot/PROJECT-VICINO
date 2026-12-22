-- Reversion de 20261221203600_moderacion_de_eventos.sql
--
-- Devuelve las tres funciones, sus comentarios y la politica de reports a como
-- los dejo 20261221201500_moderacion_permisos_del_equipo, quita las cuatro funciones y
-- los dos disparadores nuevos, y borra la version del ledger.
--
-- No toca filas, asi que ANTES conviene cerrar desde el panel los reportes de
-- eventos y restaurar los eventos que toque: despues, el panel ya no puede
-- resolver un reporte de tipo community_event ni restaurar un evento sin hilo.
-- Para contarlos:
--   select count(*) from public.reports
--    where target_type = 'community_event' and status in ('pending', 'reviewed');
--   select count(*) from public.community_events
--    where oculto_por_moderacion and post_id is null;
--
-- Si ya se publico la app que ofrece reportar eventos, revierte tambien la app.
-- El valor 'community_event' del enum se queda: Postgres no los quita.
--
-- Se corre a mano como postgres, entera: el BEGIN y el COMMIT la hacen una sola
-- transaccion. Se puede correr dos veces.

BEGIN;

SET LOCAL lock_timeout = '5s';

-- Si otra migracion cambio despues una de estas funciones, revertir aqui se
-- llevaria ese cambio.
DO $preflight$
DECLARE
  v record;
  v_cuerpo text;
BEGIN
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
    ) AS t (firma, anterior, de_la_migracion)
  LOOP
    SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_cuerpo
      FROM pg_proc p
     WHERE p.oid = to_regprocedure(v.firma);
    IF v_cuerpo IS DISTINCT FROM v.anterior AND v_cuerpo IS DISTINCT FROM v.de_la_migracion THEN
      RAISE EXCEPTION '% cambio despues de esta migracion (%): revierte antes la que la cambio',
        v.firma, coalesce(v_cuerpo, 'no existe');
    END IF;
  END LOOP;
END
$preflight$;

DROP TRIGGER IF EXISTS trg_reports_oculta_evento ON public.reports;
DROP TRIGGER IF EXISTS hilo_pasa_sus_reportes ON public.community_posts;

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

COMMENT ON FUNCTION vicino_guard.contenido_es_de(uuid, text, uuid) IS
  'true si el contenido es de esa persona: anuncio, resena que escribio o recibio, mensaje, publicacion de comunidad o su propia cuenta. La llaman las RPC de moderacion para que nadie modere lo suyo; ninguna sesion la puede ejecutar. Un tipo sin rama da 22023: un tipo moderable nuevo se anade aqui.';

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

COMMENT ON FUNCTION public.moderate_set_content_hidden(text, uuid, boolean) IS
  'Boton ocultar/restaurar del panel de admin. p_target_type es TEXTO y su vocabulario NO es el del enum reports: profile | product | review | message | community_post (el panel traduce con MODERATION_TARGET). Suspender un perfil exige admin; el resto admite tambien moderator. Versionada por primera vez en 20260912220000; antes solo existia en la base.';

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

comment on column public.community_events.oculto_por_moderacion is
  'true mientras la moderacion tenga oculto su hilo. Lo escribe solo el trigger evento_sigue_moderacion_del_hilo (1.14), que copia community_posts.is_hidden del hilo al ocultarlo o restaurarlo. Borrar el hilo no lo toca: si se oculto y despues se borro, el evento sigue oculto. Con true, ninguna lectura ni la vista previa lo muestran, tampoco al mando; cancelarlo sigue funcionando.';

DROP FUNCTION IF EXISTS vicino_guard.reporte_oculta_evento();
DROP FUNCTION IF EXISTS vicino_guard.hilo_pasa_sus_reportes();
DROP FUNCTION IF EXISTS vicino_guard.puedo_ver_evento(uuid);
DROP FUNCTION IF EXISTS vicino_guard.moderar_evento(uuid, boolean);

DO $ledger$
BEGIN
  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    EXECUTE $q$DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261221203600'$q$;
  END IF;
END
$ledger$;

COMMIT;
