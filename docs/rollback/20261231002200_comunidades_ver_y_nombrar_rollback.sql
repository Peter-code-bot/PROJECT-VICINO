-- Reversion de 20261231002200_comunidades_ver_y_nombrar.sql.
-- Deja las dos funciones como estaban el 28-dic-2026. No toca ninguna comunidad, y la web no cambia.
-- Se corre a mano como postgres, entera; se puede repetir.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- La de 20260912230000.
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
         c.es_privada = false
         or exists (select 1 from public.community_members m
                     where m.community_id = p.community_id
                       and m.user_id      = (select auth.uid())
                       and m.left_at is null)
       )
       and not public.autor_vetado_para_mi(p.author_id)
  );
$function$;

comment on function public.puedo_ver_publicacion(uuid) is
  'Comunidad viva y visible + (publica, o pertenencia) + publicacion no oculta + autor no vetado. Es la unica definicion de "ver": la consumen comentarios_de_publicacion y alternar_like_publicacion, que desde 20260912230000 exige ademas pertenencia para reaccionar.';

-- La de 20261229001500.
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
  IF p_user_id = v_viewer THEN
    RAISE EXCEPTION 'Quien manda ya modera.' USING ERRCODE = '22023';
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

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231002200';

COMMIT;
