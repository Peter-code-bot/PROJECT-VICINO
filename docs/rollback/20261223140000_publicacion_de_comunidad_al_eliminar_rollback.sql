-- Reversion de 20261223140000_publicacion_de_comunidad_al_eliminar.sql
--
-- Devuelve eliminar_publicacion_comunidad, su comentario y la politica de lectura a como
-- estaban, quita el disparador y las dos funciones nuevas, y borra la version del registro.
--
-- No toca ninguna publicacion. La columna eliminada_at y su regla se quitan solo si ninguna
-- la lleva. Si alguna se conservo, se quedan y sale un aviso: sigue oculta y sin poderse
-- restaurar, pero quien la escribio la vuelve a leer con su sesion, y desestimar su reporte
-- ya no la quita. Antes de revertir, decide que hacer con ellas.
--
-- Se corre a mano como postgres, entera: el BEGIN y el COMMIT la hacen una sola transaccion.
-- Se puede correr dos veces.

BEGIN;

SET LOCAL lock_timeout = '5s';

-- Si otra migracion cambio despues la funcion, revertir aqui se llevaria ese cambio.
DO $preflight$
DECLARE
  v_cuerpo text;
BEGIN
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_cuerpo
    FROM pg_proc p
   WHERE p.oid = to_regprocedure('public.eliminar_publicacion_comunidad(uuid)');
  IF v_cuerpo IS NULL OR v_cuerpo NOT IN ('050763efba6284bdcd14322f8fbb5d7d', 'ce0c0ff8080eafb0cefb663b8525a094') THEN
    RAISE EXCEPTION 'eliminar_publicacion_comunidad cambio despues de esta migracion (%): revierte antes la que la cambio',
      coalesce(v_cuerpo, 'no existe');
  END IF;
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

DROP FUNCTION IF EXISTS vicino_guard.quitar_publicacion(uuid);

-- La de 20260912230000.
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

DO $columna$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_attribute
     WHERE attrelid = 'public.community_posts'::regclass AND attname = 'eliminada_at' AND NOT attisdropped
  ) THEN
    IF EXISTS (SELECT 1 FROM public.community_posts WHERE eliminada_at IS NOT NULL) THEN
      RAISE WARNING 'hay publicaciones conservadas: se quedan la columna eliminada_at y su regla';
    ELSE
      ALTER TABLE public.community_posts DROP CONSTRAINT IF EXISTS community_posts_eliminada_oculta;
      ALTER TABLE public.community_posts DROP COLUMN eliminada_at;
    END IF;
  END IF;
END
$columna$;

DELETE FROM supabase_migrations.schema_migrations
 WHERE version = '20261223140000';

COMMIT;
