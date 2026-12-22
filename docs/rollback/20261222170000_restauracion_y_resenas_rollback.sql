-- Reversion de 20261222170000_restauracion_y_resenas.sql
--
-- Devuelve a como estaban las cuatro funciones que cambio y sus comentarios, la regla
-- de un reporte por persona y contenido, la politica de admin y el permiso de borrar de
-- reviews; quita la funcion nueva y borra la version del ledger.
--
-- No toca filas: los reportes, lo que se oculto o se restauro y la bitacora se quedan.
-- Si alguien ya tiene dos reportes de un mismo contenido, la regla de uno no cabe: se
-- quedan la nueva y, al llegar un reporte, la cuenta de los demas motivos, y sale un
-- aviso. El recuento al borrar el hilo de un evento si vuelve a ser el de antes. La app
-- puede seguir publicada: solo deja de ofrecerle el boton a un moderador.
--
-- Se corre a mano como postgres, entera: el BEGIN y el COMMIT la hacen una sola
-- transaccion. Se puede correr dos veces. Va antes que la de 20261222160000.

BEGIN;

SET LOCAL lock_timeout = '5s';

-- Si otra migracion cambio despues una de estas funciones, revertir aqui se llevaria
-- ese cambio.
DO $preflight$
DECLARE
  v record;
  v_cuerpo text;
BEGIN
  FOR v IN
    SELECT * FROM (VALUES
      ('public.moderate_set_content_hidden(text,uuid,boolean)',
       '362a9d17b50c87ac41cd620674f6bb74', '2b82f2ed74a092095309125b2f15f687'),
      ('vicino_guard.hilo_pasa_sus_reportes()',
       'eba0a28c7a61e9dadf26a9fc63814241', '1a1b4f3f90d11859b3ca809131a4774b'),
      ('vicino_guard.reporte_oculta_evento()',
       '7859636c3e317f405ab97ebd67ebf8cb', 'f27b872b866638962100ce30515a3953'),
      ('vicino_guard.reportado_por_seguridad_infantil(text,uuid)',
       NULL, '5a416bc4fae2aaa4eea34ebd750fb1b9')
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

  SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_cuerpo
    FROM pg_proc p
   WHERE p.oid = to_regprocedure('public.auto_hide_on_threshold()');
  IF v_cuerpo IS NULL OR v_cuerpo NOT IN (
    'd68dcec598d7ae99ebea1f93f25d39c8', '44eb0c940641231a4a9c49d44c7ae6a4',
    'c0561f98a3610ac3ce139ce2ed1194f0', '1ceeb4413f3e153afd1b4ac16b817944'
  ) THEN
    RAISE EXCEPTION 'public.auto_hide_on_threshold() cambio despues de esta migracion (%): revierte antes la que la cambio',
      coalesce(v_cuerpo, 'no existe');
  END IF;
END
$preflight$;

-- Cuerpo y comentario de 20261221203600.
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

-- Cuerpo y comentario de 20261222160000.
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
     AND r.status IN ('pending'::public.report_status, 'reviewed'::public.report_status)
     AND NOT EXISTS (
       SELECT 1
         FROM public.reports y
        WHERE y.target_type = 'community_event'::public.report_target_type
          AND y.target_id = v_evento
          AND y.reporter_id = r.reporter_id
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
               AND r.status IN ('pending'::public.report_status, 'reviewed'::public.report_status)) >= 3;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'no se pudieron contar los reportes del evento %: %', v_evento, SQLERRM;
  END;
  RETURN OLD;
END;
$function$;

COMMENT ON FUNCTION vicino_guard.hilo_pasa_sus_reportes() IS
  'Antes de borrar una publicacion de muro (trigger hilo_pasa_sus_reportes). Si es el hilo de un evento, sus reportes pendientes o en revision pasan a apuntar al evento, salvo que esa persona ya lo hubiera reportado; si asi junta 3 abiertos de personas con cuenta, el evento se oculta. Un fallo solo avisa, salvo al pasar los de child_safety: entonces la publicacion no se borra.';

DROP FUNCTION IF EXISTS vicino_guard.reportado_por_seguridad_infantil(text, uuid);

-- Con dos reportes de una persona sobre lo mismo, contar reportes contaria doble: las dos
-- cosas vuelven juntas o se quedan juntas.
DO $un_reporte$
DECLARE
  v record;
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.reports r
     WHERE r.reporter_id IS NOT NULL
     GROUP BY r.reporter_id, r.target_type, r.target_id
    HAVING count(*) > 1
  ) THEN
    RAISE WARNING 'hay quien tiene dos reportes del mismo contenido: se quedan la regla nueva y la cuenta de los demas motivos';
    RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.reports'::regclass AND conname = 'reports_reporter_target_unique'
  ) THEN
    ALTER TABLE public.reports
      ADD CONSTRAINT reports_reporter_target_unique UNIQUE (reporter_id, target_type, target_id);
  END IF;
  DROP INDEX IF EXISTS public.reports_reporter_target_child_safety_unique;

  FOR v IN
    SELECT * FROM (VALUES
      ('public.auto_hide_on_threshold()',
       'COUNT(*) FILTER (WHERE reason <> ''child_safety''::report_reason) INTO cnt',
       'COUNT(*) INTO cnt'),
      ('vicino_guard.reporte_oculta_evento()',
       'count(*) FILTER (WHERE r.reason <> ''child_safety''::public.report_reason) >= 3 INTO v_ocultar',
       'count(*) >= 3 INTO v_ocultar')
    ) AS t (firma, los_demas, todos)
  LOOP
    EXECUTE replace(pg_get_functiondef(v.firma::regprocedure), v.los_demas, v.todos);
  END LOOP;
END
$un_reporte$;

-- La politica, como la dejo 20260602000001.
GRANT DELETE ON public.reviews TO authenticated;
DROP POLICY IF EXISTS "Admin can manage reviews" ON public.reviews;
CREATE POLICY "Admin can manage reviews" ON public.reviews
  FOR ALL TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = (select auth.uid()) AND role = 'admin'
  ));

DELETE FROM supabase_migrations.schema_migrations
 WHERE version = '20261222170000';

COMMIT;
