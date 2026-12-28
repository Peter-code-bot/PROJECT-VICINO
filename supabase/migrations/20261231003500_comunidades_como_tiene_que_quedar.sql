-- Entrar o salir de una comunidad, y dar o quitar «Me gusta», mandando cómo tiene que quedar.
--
--   public.establecer_membresia_comunidad(uuid, boolean)   true: queda dentro; false: queda fuera
--   public.establecer_like_publicacion(uuid, boolean)      true: con «Me gusta»; false: sin él
--
-- Repetir la misma petición no cambia nada, así que un toque cuya respuesta se perdió se puede volver a mandar. Cuando hay
-- algo que cambiar lo hacen alternar_membresia_comunidad y alternar_like_publicacion, con sus reglas, sus topes y sus
-- mensajes; estas miran antes cómo está, con la misma llave que toman aquellas. Contestan lo mismo que ellas.
--
-- Qué NO cambia: las dos funciones que alternan (las siguen usando las pestañas ya abiertas), ninguna fila ni otro permiso.
--
-- ORDEN: antes de la web. La web anterior no las llama; la nueva, si no existen, usa las de siempre.
-- Se puede repetir. Sin BEGIN/COMMIT: la transacción la pone quien la aplica.
-- Reversión: docs/rollback/20261231003500_comunidades_como_tiene_que_quedar_rollback.sql
-- Prueba: scripts/test-comunidades-como-tiene-que-quedar-sql.ts

SET LOCAL lock_timeout = '5s';

-- FRENO. Las dos que alternan son las conocidas: de ellas dependen la llave y lo que se contesta.
DO $freno$
DECLARE
  v record;
  v_md5 text;
BEGIN
  FOR v IN
    SELECT * FROM (VALUES
      ('public.alternar_membresia_comunidad(uuid)', 'd1010dc7a2f58bc2897a9800f2819532', 'd1010dc7a2f58bc2897a9800f2819532'),
      ('public.alternar_like_publicacion(uuid)', 'fc3e972bd96d81250b2c9075b3bdefc1', 'fc3e972bd96d81250b2c9075b3bdefc1'),
      ('public.establecer_membresia_comunidad(uuid,boolean)', NULL, 'adb25d15ec6fcf326c54d3f3ee03e64d'),
      ('public.establecer_like_publicacion(uuid,boolean)', NULL, 'dc074a6d74249bd8ed79ae213751a193')
    ) AS t (firma, vigente, nueva)
  LOOP
    v_md5 := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure(v.firma));
    IF v_md5 IS DISTINCT FROM v.vigente AND v_md5 IS DISTINCT FROM v.nueva THEN
      RAISE EXCEPTION 'FRENO: % no es la conocida (md5 %). No se aplica nada.', v.firma, coalesce(v_md5, 'no existe');
    END IF;
  END LOOP;
END
$freno$;

-- Con los permisos de quien llama: el número de miembros sale solo si puede ver la comunidad.
CREATE OR REPLACE FUNCTION public.establecer_membresia_comunidad(p_community_id uuid, p_miembro boolean)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  v_viewer uuid := (SELECT auth.uid());
BEGIN
  IF v_viewer IS NULL THEN
    RAISE EXCEPTION 'Necesitas iniciar sesion.' USING ERRCODE = '42501';
  END IF;
  IF p_community_id IS NULL OR p_miembro IS NULL THEN
    RAISE EXCEPTION 'Faltan datos.' USING ERRCODE = '22023';
  END IF;

  -- La misma llave, y la primera, que toma alternar_membresia_comunidad: de aqui
  -- al final nadie mas cambia las membresias de esta persona.
  PERFORM pg_advisory_xact_lock(hashtextextended('comunidad:membresia:' || v_viewer::text, 0));

  IF public.es_miembro_de_comunidad(p_community_id) IS DISTINCT FROM p_miembro THEN
    RETURN public.alternar_membresia_comunidad(p_community_id);
  END IF;

  RETURN jsonb_build_object(
    'soy_miembro', p_miembro,
    'miembros_count', COALESCE((SELECT c.miembros_count FROM public.communities c WHERE c.id = p_community_id), 0),
    'archivada', false);
END;
$function$;

COMMENT ON FUNCTION public.establecer_membresia_comunidad(uuid, boolean) IS
  'Entrar (true) o salir (false) de una comunidad. Repetirla no cambia nada. El cambio lo hace alternar_membresia_comunidad.';

-- community_post_likes no se lee con la sesión: por eso corre con los permisos de su dueño y comprueba quién llama.
CREATE OR REPLACE FUNCTION public.establecer_like_publicacion(p_post_id uuid, p_like boolean)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_viewer uuid := (SELECT auth.uid());
BEGIN
  IF v_viewer IS NULL THEN
    RAISE EXCEPTION 'Necesitas iniciar sesion.' USING ERRCODE = '42501';
  END IF;
  IF p_post_id IS NULL OR p_like IS NULL THEN
    RAISE EXCEPTION 'Faltan datos.' USING ERRCODE = '22023';
  END IF;
  -- Solo contesta por lo que quien llama puede ver, igual que alternar_like_publicacion.
  IF NOT public.puedo_ver_publicacion(p_post_id) THEN
    RAISE EXCEPTION 'No puedes reaccionar a esa publicacion.' USING ERRCODE = '42501';
  END IF;

  -- La misma llave que toma alternar_like_publicacion.
  PERFORM pg_advisory_xact_lock(hashtextextended('comunidad:like:' || v_viewer::text, 0));

  IF EXISTS (SELECT 1 FROM public.community_post_likes l
              WHERE l.post_id = p_post_id AND l.user_id = v_viewer) IS DISTINCT FROM p_like THEN
    RETURN public.alternar_like_publicacion(p_post_id);
  END IF;

  RETURN jsonb_build_object(
    'le_di_like', p_like,
    'likes_count', COALESCE((SELECT p.likes_count FROM public.community_posts p WHERE p.id = p_post_id), 0));
END;
$function$;

COMMENT ON FUNCTION public.establecer_like_publicacion(uuid, boolean) IS
  'Dar (true) o quitar (false) «Me gusta» a una publicacion. Repetirla no cambia nada. El cambio lo hace alternar_like_publicacion.';

REVOKE ALL ON FUNCTION public.establecer_membresia_comunidad(uuid, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.establecer_like_publicacion(uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.establecer_membresia_comunidad(uuid, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.establecer_like_publicacion(uuid, boolean) TO authenticated;

DO $verifica$
DECLARE
  v record;
BEGIN
  FOR v IN
    SELECT * FROM (VALUES
      ('public.establecer_membresia_comunidad(uuid,boolean)', 'adb25d15ec6fcf326c54d3f3ee03e64d', false),
      ('public.establecer_like_publicacion(uuid,boolean)', 'dc074a6d74249bd8ed79ae213751a193', true)
    ) AS t (firma, nueva, con_permisos_del_dueno)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                    WHERE p.oid = v.firma::regprocedure AND md5(replace(p.prosrc, chr(13), '')) = v.nueva
                      AND p.prosecdef = v.con_permisos_del_dueno)
       OR has_function_privilege('anon', v.firma, 'EXECUTE')
       OR NOT has_function_privilege('authenticated', v.firma, 'EXECUTE') THEN
      RAISE EXCEPTION '% no quedó como debe', v.firma;
    END IF;
  END LOOP;
END
$verifica$;

NOTIFY pgrst, 'reload schema';
