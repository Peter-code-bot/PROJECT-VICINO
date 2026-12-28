-- Comunidades: quien ve una publicacion y quien nombra moderadores.
--
--   puedo_ver_publicacion          sin ser miembro, una publicacion de una comunidad publica se ve con la misma regla que su muro: que
--                                  no haya un bloqueo, en ningun sentido, con quien la administra. La consumen el hilo, las guardadas,
--                                  las fijadas y las fotos. Para los miembros no cambia, ni para una comunidad sin nadie al mando.
--   nombrar_moderador_comunidad    primero mira si quien llama administra, y despues a quien nombra. Quien no administra recibe siempre
--                                  la misma respuesta. Quien si, lo mismo que antes.
--
-- Que NO cambia: las firmas, los permisos, ni ninguna fila.
--
-- ORDEN CON LA WEB: ninguno. La pagina de la comunidad ya no abre en ese caso, y la app no ofrece nombrarse a uno mismo.
--
-- FRENO. Cada una tiene que ser la revisada (20260912230000 y 20261229001500), o la de este archivo.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261231002200_comunidades_ver_y_nombrar_rollback.sql
-- Prueba: scripts/test-comunidades-ver-y-nombrar-sql.ts

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v record;
  v_md5 text;
BEGIN
  FOR v IN
    SELECT * FROM (VALUES
      ('public.puedo_ver_publicacion(uuid)', '4af2ed6931b0ccc1374ea101920b65a8', '39682cac15dedc9d128e140797418690'),
      ('public.nombrar_moderador_comunidad(uuid,uuid)', 'f408c6a38cbab83d4c9c8e4abe4fec20', '15c633ee8730f88a1410ea3780bc6ea1')
    ) AS t (firma, antes, nueva)
  LOOP
    v_md5 := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure(v.firma));
    IF v_md5 IS NULL OR v_md5 NOT IN (v.antes, v.nueva) THEN
      RAISE EXCEPTION 'FRENO: % no es la revisada (md5 %). No se aplica nada.', v.firma, coalesce(v_md5, 'no esta');
    END IF;
  END LOOP;
END
$freno$;

-- Cuerpo de 20260912230000, con la regla del muro para quien no es miembro.
create or replace function public.puedo_ver_publicacion(p_post_id uuid)
returns boolean
language sql
stable
security definer
set search_path to ''
as $function$
  select exists (
    select 1
      from public.community_posts p
      join public.communities     c on c.id = p.community_id
     where p.id = p_post_id
       and p.is_hidden   = false
       and c.is_hidden   = false
       and c.archived_at is null
       and (
         exists (select 1 from public.community_members m
                  where m.community_id = p.community_id
                    and m.user_id      = (select auth.uid())
                    and m.left_at is null)
         -- Sin ser miembro, la misma regla que el muro.
         or (c.es_privada = false and not public.hay_bloqueo_con(c.owner_id))
       )
       and not public.autor_vetado_para_mi(p.author_id)
  );
$function$;

COMMENT ON FUNCTION public.puedo_ver_publicacion(uuid) IS
  'Comunidad viva y visible + (pertenencia, o publica y sin bloqueo con quien la administra) + publicacion no oculta + autor no vetado. Es la unica definicion de "ver": la consumen el hilo, las guardadas, las fijadas, las fotos y alternar_like_publicacion, que exige ademas pertenencia para reaccionar.';

-- Cuerpo de 20261229001500, con el permiso antes que lo demas.
CREATE OR REPLACE FUNCTION public.nombrar_moderador_comunidad(
  p_community_id uuid,
  p_user_id      uuid
)
returns jsonb
language plpgsql
volatile security definer
set search_path to 'public'
as $function$
DECLARE
  v_viewer UUID;
  v_rol    TEXT;
  v_n      INT;
  v_nombre TEXT;
BEGIN
  v_viewer := (SELECT auth.uid());
  IF v_viewer IS NULL THEN
    RAISE EXCEPTION 'Necesitas iniciar sesion.' USING ERRCODE = '42501';
  END IF;
  IF p_community_id IS NULL OR p_user_id IS NULL THEN
    RAISE EXCEPTION 'Faltan datos.' USING ERRCODE = '22023';
  END IF;
  IF (SELECT vicino_guard.cuenta_suspendida()) THEN
    RAISE EXCEPTION 'Tu cuenta esta suspendida.' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('comunidad:mando:' || p_community_id::text, 0));

  -- Con la llave ya tomada: quien paso la comunidad mientras esto esperaba ya
  -- no nombra a nadie, y menos a quien la acaba de recibir.
  IF NOT EXISTS (SELECT 1 FROM community_members m
                  WHERE m.community_id = p_community_id AND m.user_id = v_viewer
                    AND m.left_at IS NULL AND m.role = 'owner') THEN
    RAISE EXCEPTION 'Solo quien administra la comunidad puede nombrar moderadores.' USING ERRCODE = '42501';
  END IF;
  IF p_user_id = v_viewer THEN
    RAISE EXCEPTION 'Quien manda ya modera.' USING ERRCODE = '22023';
  END IF;

  SELECT m.role INTO v_rol
    FROM community_members m
   WHERE m.community_id = p_community_id AND m.user_id = p_user_id AND m.left_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Esa persona no es miembro de la comunidad.' USING ERRCODE = 'P0002';
  END IF;

  IF v_rol <> 'moderator' THEN
    SELECT count(*) INTO v_n
      FROM community_members m
     WHERE m.community_id = p_community_id AND m.left_at IS NULL AND m.role = 'moderator';
    IF v_n >= public.comunidades_limite('moderadores_por_comunidad') THEN
      RAISE EXCEPTION 'Una comunidad puede tener hasta % moderadores.',
                      public.comunidades_limite('moderadores_por_comunidad')
        USING ERRCODE = '23514';
    END IF;

    -- Cuota por quien nombra, en cualquiera de sus comunidades: el bucle
    -- quitar/nombrar contra una misma persona era una manguera de
    -- notificaciones sin freno en la base.
    SELECT count(*) INTO v_n
      FROM community_post_quota q
     WHERE q.user_id = v_viewer AND q.tipo = 'moderador'
       AND q.created_at > now() - interval '24 hours';
    IF v_n >= public.comunidades_limite('moderadores_24h') THEN
      RAISE EXCEPTION 'Solo puedes nombrar % moderadores en 24 horas.',
                      public.comunidades_limite('moderadores_24h')
        USING ERRCODE = '23514';
    END IF;

    UPDATE community_members SET role = 'moderator'
     WHERE community_id = p_community_id AND user_id = p_user_id AND left_at IS NULL;

    INSERT INTO community_post_quota (user_id, tipo) VALUES (v_viewer, 'moderador');

    IF NOT public.hay_bloqueo_con(p_user_id) THEN
      SELECT c.nombre INTO v_nombre FROM communities c WHERE c.id = p_community_id;
      PERFORM public.comunidad_notifica(
        p_user_id, 'comunidad_moderador', 'Ahora eres moderador',
        'Te nombraron moderador de ' || COALESCE(v_nombre, 'una comunidad'),
        jsonb_build_object('community_id', p_community_id));
    END IF;
  END IF;

  SELECT count(*) INTO v_n
    FROM community_members m
   WHERE m.community_id = p_community_id AND m.left_at IS NULL AND m.role = 'moderator';

  RETURN jsonb_build_object('community_id', p_community_id, 'user_id', p_user_id,
                            'role', 'moderator', 'moderadores_count', v_n);
END;
$function$;

DO $verifica$
DECLARE
  v_firma text;
BEGIN
  FOREACH v_firma IN ARRAY ARRAY['public.puedo_ver_publicacion(uuid)', 'public.nombrar_moderador_comunidad(uuid,uuid)'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                    WHERE p.oid = v_firma::regprocedure AND p.prosecdef AND p.proconfig IS NOT NULL
                      AND p.proowner = (SELECT c.relowner FROM pg_catalog.pg_class c WHERE c.oid = 'public.user_blocks'::regclass))
       OR has_function_privilege('anon', v_firma, 'EXECUTE') OR NOT has_function_privilege('authenticated', v_firma, 'EXECUTE') THEN
      RAISE EXCEPTION '% no quedo como debe. No se aplica nada.', v_firma;
    END IF;
  END LOOP;
END
$verifica$;
