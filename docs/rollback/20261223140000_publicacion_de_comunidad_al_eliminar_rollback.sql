-- Reversion de 20261223140000_publicacion_de_comunidad_al_eliminar.sql
--
-- Devuelve las tres funciones que cambio, el comentario de una y la politica de lectura a
-- como estaban, quita el disparador y las funciones nuevas, y borra la version del registro.
--
-- No toca ninguna publicacion. La columna eliminada_at y su regla se quitan solo si ninguna
-- la lleva. Si alguna se conservo, se quedan y sale un aviso: sigue oculta, sin poderse
-- restaurar y solo para un admin, pero desestimar su reporte ya no la quita. Antes de
-- revertir, decide que hacer con ellas.
--
-- Se corre a mano como postgres, entera: el BEGIN y el COMMIT la hacen una sola transaccion.
-- Se puede correr dos veces.

BEGIN;

SET LOCAL lock_timeout = '5s';

-- Si otra migracion cambio despues una de las funciones, revertir aqui se llevaria ese cambio.
DO $preflight$
DECLARE
  v record;
  v_vivo text;
BEGIN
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
      RAISE EXCEPTION '% cambio despues de esta migracion (%): revierte antes la que la cambio',
        v.firma, coalesce(v_vivo, 'no existe');
    END IF;
  END LOOP;
END
$preflight$;

DROP TRIGGER IF EXISTS trg_reports_suelta_publicacion ON public.reports;
DROP FUNCTION IF EXISTS vicino_guard.reporte_suelta_publicacion();

create or replace function public.eliminar_publicacion_comunidad(p_post_id uuid)
returns jsonb
language plpgsql
volatile security definer
set search_path to 'public'
as $function$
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

  SELECT p.author_id, p.community_id, p.parent_post_id
    INTO v_autor, v_comunidad, v_madre
    FROM community_posts p WHERE p.id = p_post_id;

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

  -- Si es una publicacion de muro, la FK compuesta se lleva sus comentarios,
  -- incluidos los de otras personas. Es lo que hace todo el mundo, pero es
  -- destruccion de contenido ajeno por accion de un tercero y la UI tiene que
  -- advertirlo antes de borrar.
  DELETE FROM community_posts WHERE id = p_post_id;

  RETURN jsonb_build_object('borrado', TRUE);
END;
$function$;

comment on function public.eliminar_publicacion_comunidad(uuid) is
  'Borrado DURO de publicacion o comentario. Puede el autor, el autor de la madre, el mando local o admin/moderator global. Un id inexistente devuelve {"borrado": false} en vez de error: idempotente, y no confirma la existencia de ids ajenos.';

DROP FUNCTION IF EXISTS vicino_guard.quitar_publicacion(uuid, boolean);

-- La de 20261222160000.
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
        FROM public.community_posts x WHERE x.id = NEW.target_id FOR KEY SHARE;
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

-- La de 20261214120000.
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
   WHERE p.id = p_post_id;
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
   WHERE p.id = p_post_id;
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

-- La politica de 20260912230000. Si alguna se conservo, se quedan la columna y su regla, y a
-- esas las sigue leyendo solo un admin.
DO $lectura$
DECLARE
  v_conservadas boolean := false;
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_attribute
     WHERE attrelid = 'public.community_posts'::regclass AND attname = 'eliminada_at' AND NOT attisdropped
  ) THEN
    v_conservadas := EXISTS (SELECT 1 FROM public.community_posts WHERE eliminada_at IS NOT NULL);
  END IF;

  IF v_conservadas THEN
    RAISE WARNING 'hay publicaciones conservadas: se quedan la columna eliminada_at y su regla';
    ALTER POLICY "publicaciones: solo dentro de mi comunidad" ON public.community_posts
      USING (
        (author_id = (select auth.uid()) and eliminada_at is null)
        or (select public.has_role((select auth.uid()), 'admin'::app_role))
        or ((select public.has_role((select auth.uid()), 'moderator'::app_role)) and eliminada_at is null)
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
    RETURN;
  END IF;

  ALTER POLICY "publicaciones: solo dentro de mi comunidad" ON public.community_posts
    USING (
      author_id = (select auth.uid())
      or (select public.has_role((select auth.uid()), 'admin'::app_role))
      or (select public.has_role((select auth.uid()), 'moderator'::app_role))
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
  ALTER TABLE public.community_posts DROP CONSTRAINT IF EXISTS community_posts_eliminada_oculta;
  ALTER TABLE public.community_posts DROP COLUMN IF EXISTS eliminada_at;
END
$lectura$;

DROP FUNCTION IF EXISTS vicino_guard.publicacion_solo_para_admin(uuid);

DELETE FROM supabase_migrations.schema_migrations
 WHERE version = '20261223140000';

COMMIT;
