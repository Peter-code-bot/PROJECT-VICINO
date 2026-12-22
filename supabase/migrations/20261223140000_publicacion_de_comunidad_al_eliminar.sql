-- Al eliminar una publicacion o un comentario de comunidad, lo que esta en revision por
-- seguridad infantil se conserva oculto.
--
-- Que queda:
--   1. eliminar_publicacion_comunidad quita lo mismo que siempre, salvo lo que tenga un
--      reporte de seguridad infantil sin desestimar. Eso se queda oculto y con la fecha en
--      eliminada_at: una publicacion, con sus comentarios; un comentario, el solo.
--   2. Lo que lleva esa fecha no se puede restaurar, y quien lo escribio ya no lo lee. Lo lee
--      el equipo, como todo lo que esta oculto.
--   3. Al desestimar el ultimo de esos reportes, se termina de quitar.
--   4. Una cuenta suspendida no elimina, igual que no publica.
--
-- Que NO cambia: quien puede eliminar ni la respuesta que recibe; el hilo de un evento, cuyos
-- reportes pasan al evento (20261222170000); los reportes por otros motivos; la baja de una
-- cuenta; ninguna fila.
--
-- Orden con la app: ninguno. El panel explica con su propio texto que algo asi no se restaura;
-- sin ese texto dice "No se pudo restaurar la publicacion.".
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261223140000_publicacion_de_comunidad_al_eliminar_rollback.sql
-- Prueba: scripts/test-publicacion-de-comunidad-al-eliminar-sql.ts

SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 0. La funcion y la politica que cambian son las conocidas
-- ---------------------------------------------------------------------------
DO $preflight$
DECLARE
  v_vivo text;
BEGIN
  IF to_regprocedure('vicino_guard.reportado_por_seguridad_infantil(text,uuid)') IS NULL THEN
    RAISE EXCEPTION 'falta aplicar 20261222170000_restauracion_y_resenas';
  END IF;

  -- md5 del cuerpo sin retornos de carro: el vigente el 22-dic-2026 y el de este archivo.
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_vivo
    FROM pg_proc p
   WHERE p.oid = to_regprocedure('public.eliminar_publicacion_comunidad(uuid)');
  IF v_vivo IS NULL OR v_vivo NOT IN ('050763efba6284bdcd14322f8fbb5d7d', 'ce0c0ff8080eafb0cefb663b8525a094') THEN
    RAISE EXCEPTION 'public.eliminar_publicacion_comunidad(uuid) no es la conocida (%): parte de su cuerpo vivo y rehaz esta migracion',
      coalesce(v_vivo, 'no existe');
  END IF;

  SELECT pg_get_expr(p.polqual, p.polrelid) INTO v_vivo
    FROM pg_policy p
   WHERE p.polrelid = 'public.community_posts'::regclass
     AND p.polname = 'publicaciones: solo dentro de mi comunidad';
  IF v_vivo IS NULL
     OR (md5(v_vivo) <> 'fdf9493d036e2038930bf6852e728fc4' AND v_vivo NOT LIKE '%eliminada_at IS NULL%') THEN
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
  'Cuando la elimino quien podia. Solo la llevan las que se conservan por un reporte de seguridad infantil sin desestimar, y sus comentarios: siempre ocultas (community_posts_eliminada_oculta), sin restaurar y sin que las lea quien las escribio. La escribe vicino_guard.quitar_publicacion.';

-- La de 20260912230000, con la fecha en la rama de quien la escribio.
ALTER POLICY "publicaciones: solo dentro de mi comunidad" ON public.community_posts
  USING (
    (author_id = (select auth.uid()) and eliminada_at is null)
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

-- ---------------------------------------------------------------------------
-- 2. Quitar una publicacion o un comentario, conservando lo que esta en revision
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION vicino_guard.quitar_publicacion(p_id uuid)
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

  DELETE FROM public.community_posts p WHERE p.id = p_id;
END;
$function$;

REVOKE ALL ON FUNCTION vicino_guard.quitar_publicacion(uuid)
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION vicino_guard.quitar_publicacion(uuid) IS
  'Quita una publicacion, con sus comentarios, o un comentario. Lo que tenga un reporte de child_safety sin desestimar se queda oculto y con fecha en eliminada_at: una publicacion, con sus comentarios; un comentario de una publicacion que si se quita, suelto. El hilo de un evento se quita siempre: sus reportes pasan al evento. No comprueba permisos: lo hace eliminar_publicacion_comunidad. Ninguna sesion la puede ejecutar.';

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
  -- Un comentario de una publicacion que tambien se conserva se va con ella.
  IF EXISTS (
    SELECT 1
      FROM public.community_posts p
      LEFT JOIN public.community_posts m ON m.id = p.parent_post_id
     WHERE p.id = NEW.target_id
       AND p.eliminada_at IS NOT NULL
       AND m.eliminada_at IS NULL
  ) THEN
    PERFORM vicino_guard.quitar_publicacion(NEW.target_id);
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
-- 4. Comprobar que quedo asi. Si algo no cuajo, revienta y se deshace todo
-- ---------------------------------------------------------------------------
DO $verify$
DECLARE
  v_rol text;
BEGIN
  IF NOT (SELECT p.prosecdef FROM pg_proc p WHERE p.oid = 'public.eliminar_publicacion_comunidad(uuid)'::regprocedure)
     OR NOT has_function_privilege('authenticated', 'public.eliminar_publicacion_comunidad(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.eliminar_publicacion_comunidad(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'eliminar_publicacion_comunidad no quedo con los permisos que tenia';
  END IF;

  FOREACH v_rol IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF has_function_privilege(v_rol, 'vicino_guard.quitar_publicacion(uuid)', 'EXECUTE')
       OR has_function_privilege(v_rol, 'vicino_guard.reporte_suelta_publicacion()', 'EXECUTE') THEN
      RAISE EXCEPTION '% puede ejecutar las funciones de esta migracion', v_rol;
    END IF;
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
            AND p.polname = 'publicaciones: solo dentro de mi comunidad') NOT LIKE '%eliminada_at IS NULL%' THEN
    RAISE EXCEPTION 'la lectura de community_posts no quedo con la fecha';
  END IF;
END
$verify$;
