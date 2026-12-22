-- Al eliminar una publicacion o un comentario de comunidad, lo que esta en revision por
-- seguridad infantil se conserva oculto, y lo lee un admin.
--
-- Que queda:
--   1. eliminar_publicacion_comunidad quita lo mismo que siempre, salvo lo que tenga un
--      reporte de seguridad infantil sin desestimar. Eso se queda oculto y con la fecha en
--      eliminada_at: una publicacion, con sus comentarios; un comentario, el solo.
--   2. Lo que lleva esa fecha no se puede restaurar.
--   3. Lo que se reporto por seguridad infantil lo lee un admin, que es quien lo decide.
--   4. Al desestimar el ultimo de esos reportes, se termina de quitar, y queda en audit_log
--      (delete_community_post): quien, cual, de quien y con cuantos comentarios. Nada de lo que
--      decia.
--   5. Una cuenta suspendida no elimina, igual que no publica.
--
-- La respuesta de eliminar es la de siempre, y ninguna fila cambia al aplicar esto.
--
-- Orden con la app: ninguno. El panel explica con su propio texto que algo asi no se restaura;
-- sin ese texto dice "No se pudo restaurar la publicacion.".
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261223140000_publicacion_de_comunidad_al_eliminar_rollback.sql
-- Prueba: scripts/test-publicacion-de-comunidad-al-eliminar-sql.ts

SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 0. Las funciones y la politica que cambian son las conocidas
-- ---------------------------------------------------------------------------
DO $preflight$
DECLARE
  v record;
  v_vivo text;
BEGIN
  IF to_regprocedure('vicino_guard.reportado_por_seguridad_infantil(text,uuid)') IS NULL THEN
    RAISE EXCEPTION 'falta aplicar 20261222170000_restauracion_y_resenas';
  END IF;
  IF to_regprocedure('vicino_guard.lo_decide_un_admin(text,uuid)') IS NULL THEN
    RAISE EXCEPTION 'falta aplicar 20261223150000_seguridad_infantil_lo_decide_un_admin';
  END IF;

  -- md5 de cada cuerpo sin retornos de carro: el vigente el 22-dic-2026 y el de este archivo.
  FOR v IN
    SELECT * FROM (VALUES
      ('public.eliminar_publicacion_comunidad(uuid)',
       '050763efba6284bdcd14322f8fbb5d7d', 'ce0c0ff8080eafb0cefb663b8525a094'),
      ('public.fijar_publicacion_comunidad(uuid,boolean)',
       '929f53a2620a2edb97e65267fdffb606', '19352cdcfceed6bd782a246234e4efa6'),
      ('vicino_guard.reporte_con_contenido()',
       '7176d1f782684eb0b3d92efcfbc61dbf', 'b15ba01feb4a2bc32203e6384cf62d60')
    ) AS t (firma, vigente, nueva)
  LOOP
    SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_vivo
      FROM pg_proc p
     WHERE p.oid = to_regprocedure(v.firma);
    IF v_vivo IS DISTINCT FROM v.vigente AND v_vivo IS DISTINCT FROM v.nueva THEN
      RAISE EXCEPTION '% no es la conocida (%): parte de su cuerpo vivo y rehaz esta migracion',
        v.firma, coalesce(v_vivo, 'no existe');
    END IF;
  END LOOP;

  SELECT pg_get_expr(p.polqual, p.polrelid) INTO v_vivo
    FROM pg_policy p
   WHERE p.polrelid = 'public.community_posts'::regclass
     AND p.polname = 'publicaciones: solo dentro de mi comunidad';
  IF v_vivo IS NULL
     OR (md5(v_vivo) <> 'fdf9493d036e2038930bf6852e728fc4' AND v_vivo NOT LIKE '%eliminada_at%') THEN
    RAISE EXCEPTION 'la politica de lectura de community_posts no es la conocida (%): parte de la viva y rehaz esta migracion',
      coalesce(md5(v_vivo), 'no existe');
  END IF;
END
$preflight$;

-- ---------------------------------------------------------------------------
-- 1. La fecha. Con ella la publicacion esta siempre oculta: las lecturas y los contadores,
--    que ya miran is_hidden, no necesitan saber de esta columna
-- ---------------------------------------------------------------------------
ALTER TABLE public.community_posts ADD COLUMN IF NOT EXISTS eliminada_at timestamptz;

DO $regla$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.community_posts'::regclass AND conname = 'community_posts_eliminada_oculta'
  ) THEN
    ALTER TABLE public.community_posts
      ADD CONSTRAINT community_posts_eliminada_oculta CHECK (eliminada_at IS NULL OR is_hidden);
  END IF;
END
$regla$;

COMMENT ON COLUMN public.community_posts.eliminada_at IS
  'Cuando la elimino quien podia. Solo la llevan las que se conservan por un reporte de seguridad infantil sin desestimar, y sus comentarios: siempre ocultas (community_posts_eliminada_oculta), sin restaurar y solo las lee un admin. La escribe vicino_guard.quitar_publicacion.';

-- La pregunta la politica por cada fila que solo leeria por ser moderador.
CREATE OR REPLACE FUNCTION vicino_guard.publicacion_solo_para_admin(p_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT vicino_guard.reportado_por_seguridad_infantil('community_post', p_id);
$function$;

REVOKE ALL ON FUNCTION vicino_guard.publicacion_solo_para_admin(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION vicino_guard.publicacion_solo_para_admin(uuid) TO authenticated;

COMMENT ON FUNCTION vicino_guard.publicacion_solo_para_admin(uuid) IS
  'true si esa publicacion o comentario se reporto por seguridad infantil (vicino_guard.reportado_por_seguridad_infantil): la lee y la decide un admin. La llama la politica de lectura de community_posts.';

-- La de 20260912230000, con la fecha y con lo que solo lee un admin.
ALTER POLICY "publicaciones: solo dentro de mi comunidad" ON public.community_posts
  USING (
    (author_id = (select auth.uid()) and eliminada_at is null)
    or (select public.has_role((select auth.uid()), 'admin'::app_role))
    or (
      (select public.has_role((select auth.uid()), 'moderator'::app_role))
      and eliminada_at is null
      and not vicino_guard.publicacion_solo_para_admin(id)
    )
    or (
      is_hidden = false
      and (
        community_id in (select public.mis_comunidades_ids())
        or community_id in (select public.comunidades_publicas_ids())
      )
      and not public.autor_vetado_para_mi(author_id)
      and exists (
        select 1 from public.communities c
         where c.id = community_posts.community_id
           and c.is_hidden = false
           and c.archived_at is null
      )
    )
  );

-- ---------------------------------------------------------------------------
-- 2. Quitar una publicacion o un comentario, conservando lo que esta en revision
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION vicino_guard.quitar_publicacion(p_id uuid, p_solo_conservada boolean DEFAULT false)
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
  v_en_revision uuid[];
BEGIN
  -- Los comentarios y luego la publicacion, en el orden en que los toma un reporte que oculta
  -- un comentario. Quien este reportando uno termina antes, y abajo su reporte ya se ve.
  PERFORM 1 FROM public.community_posts p WHERE p.parent_post_id = p_id ORDER BY p.id FOR UPDATE;
  PERFORM 1 FROM public.community_posts p WHERE p.id = p_id FOR UPDATE;
  -- El comentario que haya entrado en medio. Con la publicacion tomada ya no entra otro.
  PERFORM 1 FROM public.community_posts p WHERE p.parent_post_id = p_id ORDER BY p.id FOR UPDATE;

  -- Con las filas tomadas: quien la este eliminando a la vez ya termino. Un comentario de una
  -- publicacion que tambien se conserva se va con ella.
  IF p_solo_conservada AND NOT EXISTS (
    SELECT 1
      FROM public.community_posts p
      LEFT JOIN public.community_posts m ON m.id = p.parent_post_id
     WHERE p.id = p_id
       AND p.eliminada_at IS NOT NULL
       AND m.eliminada_at IS NULL
  ) THEN
    RETURN;
  END IF;

  SELECT array_agg(p.id) INTO v_en_revision
    FROM public.community_posts p
   WHERE (p.id = p_id OR p.parent_post_id = p_id)
     AND EXISTS (
       SELECT 1 FROM public.reports r
        WHERE r.target_type = 'community_post'::public.report_target_type
          AND r.target_id = p.id
          AND r.reason = 'child_safety'::public.report_reason
          AND r.status <> 'dismissed'::public.report_status
     )
     -- Los del hilo de un evento pasan al evento (hilo_pasa_sus_reportes).
     AND NOT EXISTS (SELECT 1 FROM public.community_events e WHERE e.post_id = p.id);

  IF p_id = ANY (v_en_revision) THEN
    UPDATE public.community_posts p
       SET is_hidden = true,
           eliminada_at = coalesce(p.eliminada_at, now())
     WHERE p.id = p_id OR p.parent_post_id = p_id;
    RETURN;
  END IF;

  -- Los comentarios en revision se ocultan cuando todavia son de la publicacion, que descuenta
  -- los suyos, y luego se sueltan de ella para no irse en la cascada.
  UPDATE public.community_posts p
     SET is_hidden = true,
         eliminada_at = coalesce(p.eliminada_at, now())
   WHERE p.id = ANY (v_en_revision);
  UPDATE public.community_posts p
     SET parent_post_id = NULL
   WHERE p.id = ANY (v_en_revision);

  -- De lo que se conservaba queda constancia, sin lo que decia. Por SQL, sin persona.
  IF p_solo_conservada THEN
    INSERT INTO public.audit_log (actor_id, action, target_type, target_id, metadata)
    SELECT (SELECT auth.uid()), 'delete_community_post', 'community_post', p.id::text,
           jsonb_build_object(
             'userId', p.author_id,
             'comment_count', (SELECT count(*) FROM public.community_posts c WHERE c.parent_post_id = p.id))
      FROM public.community_posts p
     WHERE p.id = p_id;
  END IF;

  DELETE FROM public.community_posts p WHERE p.id = p_id;
END;
$function$;

REVOKE ALL ON FUNCTION vicino_guard.quitar_publicacion(uuid, boolean)
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION vicino_guard.quitar_publicacion(uuid, boolean) IS
  'Quita una publicacion, con sus comentarios, o un comentario. Lo que tenga un reporte de child_safety sin desestimar se queda oculto y con fecha en eliminada_at: una publicacion, con sus comentarios; un comentario de una publicacion que si se quita, suelto. Con p_solo_conservada no toca lo que nadie ha eliminado, y anota en audit_log lo que quita. No comprueba permisos: lo hace eliminar_publicacion_comunidad. Ninguna sesion la puede ejecutar.';

-- Cuerpo de 20260912200000, con la cuenta suspendida, lo ya eliminado y la funcion de arriba.
CREATE OR REPLACE FUNCTION public.eliminar_publicacion_comunidad(p_post_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_viewer      UUID;
  v_autor       UUID;
  v_comunidad   UUID;
  v_madre       UUID;
  v_autor_madre UUID;
BEGIN
  v_viewer := (SELECT auth.uid());
  IF v_viewer IS NULL THEN
    RAISE EXCEPTION 'Necesitas iniciar sesion.' USING ERRCODE = '42501';
  END IF;
  IF (SELECT vicino_guard.cuenta_suspendida()) THEN
    RAISE EXCEPTION 'Tu cuenta esta suspendida.' USING ERRCODE = '42501';
  END IF;

  SELECT p.author_id, p.community_id, p.parent_post_id
    INTO v_autor, v_comunidad, v_madre
    FROM community_posts p
   WHERE p.id = p_post_id AND p.eliminada_at IS NULL;

  -- Idempotente, y ademas no confirma la existencia de ids ajenos.
  IF NOT FOUND THEN
    RETURN jsonb_build_object('borrado', FALSE);
  END IF;

  IF v_madre IS NOT NULL THEN
    SELECT p.author_id INTO v_autor_madre
      FROM community_posts p WHERE p.id = v_madre;
  END IF;

  IF NOT (v_autor = v_viewer
          OR COALESCE(v_autor_madre = v_viewer, FALSE)
          OR public.es_moderador_de_comunidad(v_comunidad)
          OR public.has_role(v_viewer, 'admin'::app_role)
          OR public.has_role(v_viewer, 'moderator'::app_role)) THEN
    RAISE EXCEPTION 'No puedes borrar eso.' USING ERRCODE = '42501';
  END IF;

  -- Si es una publicacion de muro se van sus comentarios, incluidos los de otras personas.
  -- Es lo que hace todo el mundo, pero es destruccion de contenido ajeno por accion de un
  -- tercero y la UI tiene que advertirlo antes de borrar.
  -- La respuesta es la misma se quite o se conserve por estar en revision.
  PERFORM vicino_guard.quitar_publicacion(p_post_id);

  RETURN jsonb_build_object('borrado', TRUE);
END;
$function$;

COMMENT ON FUNCTION public.eliminar_publicacion_comunidad(uuid) IS
  'Elimina una publicacion o un comentario. Puede el autor, el autor de la madre, el mando local o admin/moderator global, con la cuenta activa. Se borra de verdad, salvo lo que este en revision por seguridad infantil (vicino_guard.quitar_publicacion); la respuesta es la misma. Un id inexistente o ya eliminado devuelve {"borrado": false} en vez de error: idempotente, y no confirma la existencia de ids ajenos.';

-- ---------------------------------------------------------------------------
-- 3. Al desestimar el ultimo reporte, se termina de quitar
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION vicino_guard.reporte_suelta_publicacion()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  -- El hilo de un evento, no: quien lo elimina toma la publicacion y luego sus reportes
  -- (hilo_pasa_sus_reportes), y aqui seria al reves.
  IF NOT EXISTS (SELECT 1 FROM public.community_events e WHERE e.post_id = NEW.target_id) THEN
    PERFORM vicino_guard.quitar_publicacion(NEW.target_id, true);
  END IF;
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION vicino_guard.reporte_suelta_publicacion()
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION vicino_guard.reporte_suelta_publicacion() IS
  'AFTER UPDATE en reports, al desestimar uno de child_safety sobre una publicacion o un comentario (trigger trg_reports_suelta_publicacion). Si ya la habian eliminado y se conservaba, la termina de quitar; si le queda otro reporte asi, quitar_publicacion la vuelve a conservar.';

CREATE OR REPLACE TRIGGER trg_reports_suelta_publicacion
  AFTER UPDATE OF status ON public.reports
  FOR EACH ROW
  WHEN (NEW.status = 'dismissed'::public.report_status
        AND OLD.status IS DISTINCT FROM NEW.status
        AND NEW.reason = 'child_safety'::public.report_reason
        AND NEW.target_type = 'community_post'::public.report_target_type)
  EXECUTE FUNCTION vicino_guard.reporte_suelta_publicacion();

-- ---------------------------------------------------------------------------
-- 4. Lo eliminado ya no se reporta ni se fija: los cuerpos de 20261222160000 y
--    20261214120000, con la fecha
-- ---------------------------------------------------------------------------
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

create or replace function public.fijar_publicacion_comunidad(p_post_id uuid, p_fijar boolean)
returns jsonb
language plpgsql
volatile security definer
set search_path to ''
as $function$
DECLARE
  v_viewer    UUID;
  v_comunidad UUID;
  v_madre     UUID;
  v_oculta    BOOLEAN;
  v_limite    INTEGER;
BEGIN
  v_viewer := (SELECT auth.uid());
  IF v_viewer IS NULL THEN
    RAISE EXCEPTION 'Necesitas iniciar sesion.' USING ERRCODE = '42501';
  END IF;
  IF (SELECT vicino_guard.cuenta_suspendida()) THEN
    RAISE EXCEPTION 'Tu cuenta esta suspendida.' USING ERRCODE = '42501';
  END IF;
  IF p_post_id IS NULL OR p_fijar IS NULL THEN
    RAISE EXCEPTION 'Faltan datos.' USING ERRCODE = '22023';
  END IF;

  -- La comunidad de la publicacion, sin bloquear nada todavia.
  SELECT p.community_id INTO v_comunidad
    FROM public.community_posts p
   WHERE p.id = p_post_id AND p.eliminada_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Esa publicacion ya no esta disponible.' USING ERRCODE = 'P0002';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('comunidad:fijar:' || v_comunidad::text, 0));

  IF public.es_moderador_de_comunidad(v_comunidad) IS NOT TRUE THEN
    RAISE EXCEPTION 'Solo quien administra la comunidad puede hacer esto.' USING ERRCODE = '42501';
  END IF;

  -- Se vuelve a leer ya con la llave: pudo borrarse u ocultarse en medio.
  SELECT p.parent_post_id, p.is_hidden INTO v_madre, v_oculta
    FROM public.community_posts p
   WHERE p.id = p_post_id AND p.eliminada_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Esa publicacion ya no esta disponible.' USING ERRCODE = 'P0002';
  END IF;

  IF NOT p_fijar THEN
    DELETE FROM public.community_post_pins x WHERE x.post_id = p_post_id;
    RETURN jsonb_build_object('fijada', false);
  END IF;

  IF v_madre IS NOT NULL THEN
    RAISE EXCEPTION 'Solo se pueden fijar publicaciones, no comentarios.' USING ERRCODE = '22023';
  END IF;
  IF v_oculta THEN
    RAISE EXCEPTION 'Esa publicacion ya no esta disponible.' USING ERRCODE = 'P0002';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.communities c
                  WHERE c.id = v_comunidad
                    AND c.is_hidden = FALSE
                    AND c.archived_at IS NULL) THEN
    RAISE EXCEPTION 'Esa comunidad no esta disponible.' USING ERRCODE = 'P0002';
  END IF;

  -- Ya fijada: lo mismo, sin tocar el tope.
  IF EXISTS (SELECT 1 FROM public.community_post_pins x WHERE x.post_id = p_post_id) THEN
    RETURN jsonb_build_object('fijada', true);
  END IF;

  v_limite := public.comunidades_limite('fijadas');
  IF (SELECT count(*)
        FROM public.community_post_pins x
        JOIN public.community_posts q ON q.id = x.post_id
       WHERE x.community_id = v_comunidad
         AND q.is_hidden = FALSE) >= v_limite THEN
    RAISE EXCEPTION 'Ya hay % publicaciones fijadas. Quita una para fijar otra.', v_limite
      USING ERRCODE = '23514';
  END IF;

  INSERT INTO public.community_post_pins (post_id, community_id, fijada_por)
  VALUES (p_post_id, v_comunidad, v_viewer)
  ON CONFLICT (post_id) DO NOTHING;

  RETURN jsonb_build_object('fijada', true);
END;
$function$;

-- ---------------------------------------------------------------------------
-- 5. Comprobar que quedo asi. Si algo no cuajo, revienta y se deshace todo
-- ---------------------------------------------------------------------------
DO $verify$
DECLARE
  v_firma text;
  v_rol text;
BEGIN
  FOREACH v_firma IN ARRAY ARRAY[
    'public.eliminar_publicacion_comunidad(uuid)',
    'public.fijar_publicacion_comunidad(uuid,boolean)',
    'vicino_guard.publicacion_solo_para_admin(uuid)'
  ] LOOP
    IF NOT (SELECT p.prosecdef FROM pg_proc p WHERE p.oid = v_firma::regprocedure)
       OR NOT has_function_privilege('authenticated', v_firma, 'EXECUTE')
       OR has_function_privilege('anon', v_firma, 'EXECUTE') THEN
      RAISE EXCEPTION '% no quedo con sus permisos', v_firma;
    END IF;
  END LOOP;

  FOREACH v_rol IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    FOREACH v_firma IN ARRAY ARRAY[
      'vicino_guard.quitar_publicacion(uuid,boolean)',
      'vicino_guard.reporte_suelta_publicacion()',
      'vicino_guard.reporte_con_contenido()'
    ] LOOP
      IF has_function_privilege(v_rol, v_firma, 'EXECUTE') THEN
        RAISE EXCEPTION '% puede ejecutar %', v_rol, v_firma;
      END IF;
    END LOOP;
  END LOOP;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.community_posts'::regclass
       AND conname = 'community_posts_eliminada_oculta' AND convalidated
  ) THEN
    RAISE EXCEPTION 'community_posts quedo sin la regla de eliminada_at';
  END IF;

  IF (SELECT count(*) FROM pg_policy p
       WHERE p.polrelid = 'public.community_posts'::regclass
         AND p.polcmd IN ('r', '*')) <> 1
     OR (SELECT pg_get_expr(p.polqual, p.polrelid) FROM pg_policy p
          WHERE p.polrelid = 'public.community_posts'::regclass
            AND p.polname = 'publicaciones: solo dentro de mi comunidad') NOT LIKE '%publicacion_solo_para_admin%' THEN
    RAISE EXCEPTION 'la lectura de community_posts no quedo como la deja esta migracion';
  END IF;
END
$verify$;
