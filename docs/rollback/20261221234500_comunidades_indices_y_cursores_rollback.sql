-- ===========================================================================
-- Reversion de 20261221234500_comunidades_indices_y_cursores.sql
--
-- Deja la base como estaba antes de la migracion:
--   1. Se quitan las firmas con cursor compuesto de asistentes_de_evento y de
--      vetados_de_comunidad.
--   2. asistentes_de_evento, vetados_de_comunidad y expulsar_miembro_comunidad
--      vuelven a su definicion de 20261214120000, copiada sin cambios: cuerpo,
--      COMMENT y permisos.
--   3. Se quitan los nueve indices.
-- No borra ni cambia datos.
--
-- ANTES, LA WEB. Si ya esta publicada la web que manda p_desde_user, o que manda
-- p_limite a vetados_de_comunidad, hay que revertir primero esa web: las firmas
-- de 20261214120000 no reciben esos argumentos.
--
-- No revisa los cuerpos vivos antes de reemplazarlos: tambien deja en
-- 20261214120000 una base con una version anterior de esta migracion.
--
-- La reversion de 20261214120000 ya no se puede correr sola: devuelve
-- delete_user_data a como estaba antes de 20261215200000 y 20261217090500, y
-- quita estas funciones por su firma de 20261214120000. Para revertir
-- 20261214120000 hay que rehacer antes ese archivo a partir de los cuerpos
-- vivos, y correr primero esta reversion.
--
-- Se aplica a mano y entera: el BEGIN y el COMMIT de abajo la hacen una sola
-- transaccion. Se puede correr dos veces: todo es CREATE OR REPLACE o IF EXISTS.
-- lock_timeout corta la espera si una sesion larga tiene tomada alguna tabla; en
-- ese caso nada se aplica y se vuelve a correr.
--
-- DESPUES. La fila de la migracion se queda en el historial. Para volver a
-- aplicarla con scripts/apply-migration.mjs hay que borrarla antes (la
-- herramienta se niega a reaplicar una version):
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261221234500';
-- ===========================================================================
BEGIN;

SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. Las firmas con cursor compuesto.
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.asistentes_de_evento(uuid, integer, timestamptz, uuid);
DROP FUNCTION IF EXISTS public.vetados_de_comunidad(uuid, integer, timestamptz, uuid);

-- ---------------------------------------------------------------------------
-- 2. Las tres funciones, copiadas sin cambios de 20261214120000 (3.8, 6.3 y
--    6.1).
-- ---------------------------------------------------------------------------
create or replace function public.asistentes_de_evento(
  p_event_id uuid,
  p_limite   integer     default 100,
  p_desde    timestamptz default null
)
returns table (
  user_id    uuid,
  nombre     text,
  foto       text,
  created_at timestamptz
)
language plpgsql
stable security definer
set search_path to 'public'
as $function$
DECLARE
  v_comunidad UUID;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Necesitas iniciar sesion.' USING ERRCODE = '42501';
  END IF;

  SELECT e.community_id INTO v_comunidad
    FROM public.community_events e
   WHERE e.id = p_event_id
     AND e.oculto_por_moderacion = false;
  IF NOT FOUND OR NOT public.comunidad_ve_eventos(v_comunidad) THEN
    RAISE EXCEPTION 'Ese evento no esta disponible.' USING ERRCODE = 'P0002';
  END IF;
  IF public.es_moderador_de_comunidad(v_comunidad) IS NOT TRUE THEN
    RAISE EXCEPTION 'Solo quien administra la comunidad puede hacer esto.' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
    SELECT r.user_id,
           public.profile_public_name(pf.nombre, pf.es_vendedor, pf.seller_type, pf.nombre_negocio),
           pf.foto,
           r.created_at
      FROM public.community_event_rsvps r
      JOIN public.profiles pf ON pf.id = r.user_id
     WHERE r.event_id = p_event_id
       AND pf.is_hidden = false
       AND (p_desde IS NULL OR r.created_at > p_desde)
     ORDER BY r.created_at, r.user_id
     LIMIT LEAST(GREATEST(COALESCE(p_limite, 100), 1), 100);
END;
$function$;

comment on function public.asistentes_de_evento(uuid, integer, timestamptz) is
  'Quienes marcaron "Asistire" en un evento, solo para su mando (owner o moderador; 42501 si no): user_id, nombre visible (profile_public_name), foto y created_at, sin perfiles ocultos, por created_at. Pagina con p_desde (created_at de la ultima fila anterior); limite de 1 a 100. Evento inexistente, que no se ve u oculto por moderacion: P0002.';

revoke all on function public.asistentes_de_evento(uuid, integer, timestamptz) from public, anon, authenticated;
grant execute on function public.asistentes_de_evento(uuid, integer, timestamptz) to authenticated;

create or replace function public.vetados_de_comunidad(p_community_id uuid)
returns table (
  user_id   uuid,
  nombre    text,
  foto      text,
  vetado_at timestamptz
)
language plpgsql
stable security definer
set search_path to ''
as $function$
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Necesitas iniciar sesion.' USING ERRCODE = '42501';
  END IF;
  IF public.es_moderador_de_comunidad(p_community_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'Solo quien administra la comunidad puede hacer esto.' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
    SELECT b.user_id,
           public.profile_public_name(pf.nombre, pf.es_vendedor, pf.seller_type, pf.nombre_negocio),
           pf.foto,
           b.created_at
      FROM public.community_bans b
      JOIN public.profiles pf ON pf.id = b.user_id
     WHERE b.community_id = p_community_id
       AND pf.is_hidden = false
     ORDER BY b.created_at DESC, b.user_id;
END;
$function$;

comment on function public.vetados_de_comunidad(uuid) is
  'Los vetados de una comunidad, solo para su mando (owner o moderador; 42501 si no): user_id, nombre visible (profile_public_name), foto y vetado_at (cuando se veto), por vetado_at descendente. Sin perfiles ocultos. No dice quien veto.';

revoke all on function public.vetados_de_comunidad(uuid) from public, anon, authenticated;
grant execute on function public.vetados_de_comunidad(uuid) to authenticated;

create or replace function public.expulsar_miembro_comunidad(
  p_community_id uuid,
  p_user_id      uuid,
  p_vetar        boolean default true
)
returns jsonb
language plpgsql
volatile security definer
set search_path to ''
as $function$
DECLARE
  v_viewer  UUID;
  v_privada BOOLEAN;
  v_rol     TEXT;
  v_vetado  BOOLEAN;
  v_enlaces UUID[];
BEGIN
  v_viewer := (SELECT auth.uid());
  IF v_viewer IS NULL THEN
    RAISE EXCEPTION 'Necesitas iniciar sesion.' USING ERRCODE = '42501';
  END IF;
  IF p_community_id IS NULL OR p_user_id IS NULL OR p_vetar IS NULL THEN
    RAISE EXCEPTION 'Faltan datos.' USING ERRCODE = '22023';
  END IF;
  IF (SELECT vicino_guard.cuenta_suspendida()) THEN
    RAISE EXCEPTION 'Tu cuenta esta suspendida.' USING ERRCODE = '42501';
  END IF;
  IF p_user_id = v_viewer THEN
    RAISE EXCEPTION 'No puedes sacar tu propia cuenta.' USING ERRCODE = '22023';
  END IF;

  -- Primero la llave de quien sale; despues sus enlaces activos en esta
  -- comunidad, bloqueados por id (el orden de canjear: membresia, filas de
  -- enlace, mando), y al final la llave de la comunidad. Todo lo que sigue se
  -- lee y se escribe con las dos llaves tomadas.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('comunidad:membresia:' || p_user_id::text, 0));
  v_enlaces := ARRAY(SELECT i.id
                       FROM public.community_invites i
                      WHERE i.community_id = p_community_id
                        AND i.creada_por   = p_user_id
                        AND i.revocada_at IS NULL
                      ORDER BY i.id
                        FOR UPDATE);
  PERFORM pg_advisory_xact_lock(
    hashtextextended('comunidad:mando:' || p_community_id::text, 0));

  SELECT c.es_privada INTO v_privada
    FROM public.communities c
   WHERE c.id = p_community_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Esa comunidad no esta disponible.' USING ERRCODE = 'P0002';
  END IF;
  IF public.es_moderador_de_comunidad(p_community_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'Solo quien administra la comunidad puede hacer esto.' USING ERRCODE = '42501';
  END IF;

  SELECT m.role INTO v_rol
    FROM public.community_members m
   WHERE m.community_id = p_community_id
     AND m.user_id      = p_user_id
     AND m.left_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Esa persona no es miembro de la comunidad.' USING ERRCODE = 'P0002';
  END IF;
  -- Al dueno no lo saca nadie; a un moderador, solo el dueno.
  IF v_rol = 'owner'
     OR (v_rol = 'moderator'
         AND NOT EXISTS (SELECT 1
                           FROM public.community_members m
                          WHERE m.community_id = p_community_id
                            AND m.user_id      = v_viewer
                            AND m.left_at IS NULL
                            AND m.role = 'owner')) THEN
    RAISE EXCEPTION 'Un moderador solo puede sacar a miembros.' USING ERRCODE = '42501';
  END IF;

  -- La salida. Si la fila ya no esta (un borrado directo de auth.users, que
  -- no toma la llave de membresia), no hay a quien sacar.
  UPDATE public.community_members m
     SET left_at = now(), role = 'member'
   WHERE m.community_id = p_community_id
     AND m.user_id      = p_user_id
     AND m.left_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Esa persona no es miembro de la comunidad.' USING ERRCODE = 'P0002';
  END IF;

  -- Sus enlaces activos en esta comunidad se revocan con la salida: con veto
  -- o sin el, ya no los reparte. Solo las filas que se bloquearon arriba: una
  -- fila de enlace nunca se toma despues de la llave de mando.
  UPDATE public.community_invites i
     SET revocada_at = now()
   WHERE i.id = ANY (v_enlaces)
     AND i.revocada_at IS NULL;

  UPDATE public.community_join_requests r
     SET status = 'cancelada', resolved_at = now(), resolved_by = v_viewer
   WHERE r.community_id = p_community_id
     AND r.user_id      = p_user_id
     AND r.status       = 'pendiente';

  -- El pase: si la comunidad es privada, o si la persona tiene un pase
  -- vigente aunque hoy sea publica (la aceptaron cuando era privada), la
  -- ultima resuelta pasa a ser esta rechazada, y si la comunidad se vuelve a
  -- cerrar ese pase no revive. Se mira despues de cancelar sus pendientes:
  -- una cancelada no cuenta como resuelta, asi que no quita el pase.
  IF v_privada OR public.solicitud_aceptada_vigente(p_community_id, p_user_id) THEN
    INSERT INTO public.community_join_requests
           (community_id, user_id, status, resolved_at, resolved_by)
    VALUES (p_community_id, p_user_id, 'rechazada', now(), v_viewer);
  END IF;

  IF p_vetar THEN
    INSERT INTO public.community_bans (community_id, user_id, vetado_por)
    VALUES (p_community_id, p_user_id, v_viewer)
    ON CONFLICT (community_id, user_id) DO NOTHING;
  END IF;
  v_vetado := EXISTS (SELECT 1
                        FROM public.community_bans b
                       WHERE b.community_id = p_community_id
                         AND b.user_id      = p_user_id);

  RETURN jsonb_build_object('expulsado', TRUE, 'vetado', v_vetado);
END;
$function$;

comment on function public.expulsar_miembro_comunidad(uuid, uuid, boolean) is
  'El mando saca a alguien de su comunidad (D6) y recibe {expulsado: true, vetado}. El dueno saca a cualquiera menos a si mismo; un moderador solo a member; al dueno no lo saca nadie. Orden: sesion, datos (22023), cuenta no suspendida, no a si mismo (22023), llave comunidad:membresia:<persona>, sus enlaces activos en la comunidad (FOR UPDATE por id) y despues la llave comunidad:mando:<comunidad>, comunidad inexistente (P0002), sin mando (42501), la persona no es miembro activo (P0002), su rol (42501). Pone left_at y role = member (los triggers sueltan sus asistencias a eventos que no han terminado y bajan miembros_count), revoca esos enlaces (revocada_at = now(); los ya revocados conservan su fecha), cancela sus pendientes en esa comunidad resueltas por quien saca, registra una rechazada ya resuelta que quita el pase si la comunidad es privada o si la persona tiene un pase vigente (solicitud_aceptada_vigente, aunque hoy sea publica), y con p_vetar (por omision true) agrega el veto en la misma transaccion. vetado dice si la persona queda vetada. Funciona con la comunidad en cualquier estado. No avisa a nadie.';

revoke all on function public.expulsar_miembro_comunidad(uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.expulsar_miembro_comunidad(uuid, uuid, boolean) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Los nueve indices.
-- ---------------------------------------------------------------------------
DROP INDEX IF EXISTS public.idx_community_invites_creada_por;
DROP INDEX IF EXISTS public.idx_community_events_creado_por;
DROP INDEX IF EXISTS public.idx_community_event_rsvps_evento;
DROP INDEX IF EXISTS public.idx_community_bans_user_id;
DROP INDEX IF EXISTS public.idx_community_bans_vetado_por;
DROP INDEX IF EXISTS public.idx_community_bans_comunidad;
DROP INDEX IF EXISTS public.idx_community_post_pins_fijada_por;
DROP INDEX IF EXISTS public.idx_communities_organizador_id;
DROP INDEX IF EXISTS public.idx_communities_organizador_verificado_por;

-- ---------------------------------------------------------------------------
-- Comprobaciones: los tres cuerpos son los de 20261214120000 y no queda nada de
-- la migracion. Si no, se detiene y no se aplica nada.
-- ---------------------------------------------------------------------------
DO $verify_rollback$
DECLARE
  f     record;
  v_mal text;
BEGIN
  SELECT string_agg(x, ', ')
    INTO v_mal
    FROM unnest(ARRAY[
      'public.asistentes_de_evento(uuid, integer, timestamptz, uuid)',
      'public.vetados_de_comunidad(uuid, integer, timestamptz, uuid)'
    ]) x
   WHERE to_regprocedure(x) IS NOT NULL;
  IF v_mal IS NOT NULL THEN
    RAISE EXCEPTION 'VERIFY ROLLBACK: queda %', v_mal;
  END IF;

  FOR f IN
    SELECT e.firma, e.esperado, md5(replace(p.prosrc, chr(13) || chr(10), chr(10))) AS vivo
      FROM (VALUES
        ('public.asistentes_de_evento(uuid, integer, timestamptz)', '4ac55bc823539762774925a351838046'),
        ('public.vetados_de_comunidad(uuid)',                       '1106e35a41ea088e25399718a2bd24ea'),
        ('public.expulsar_miembro_comunidad(uuid, uuid, boolean)',  'e2ee7145cd41b11ba7d85a6ce7317b16')
      ) AS e(firma, esperado)
      LEFT JOIN pg_catalog.pg_proc p ON p.oid = to_regprocedure(e.firma)
  LOOP
    IF f.vivo IS DISTINCT FROM f.esperado THEN
      RAISE EXCEPTION 'VERIFY ROLLBACK: % no es la de 20261214120000 (md5 % y debe ser %)', f.firma, f.vivo, f.esperado;
    END IF;
  END LOOP;

  SELECT string_agg(x, ', ')
    INTO v_mal
    FROM unnest(ARRAY[
      'idx_community_invites_creada_por',
      'idx_community_events_creado_por',
      'idx_community_event_rsvps_evento',
      'idx_community_bans_user_id',
      'idx_community_bans_vetado_por',
      'idx_community_bans_comunidad',
      'idx_community_post_pins_fijada_por',
      'idx_communities_organizador_id',
      'idx_communities_organizador_verificado_por'
    ]) x
   WHERE to_regclass('public.' || x) IS NOT NULL;
  IF v_mal IS NOT NULL THEN
    RAISE EXCEPTION 'VERIFY ROLLBACK: quedan los indices %', v_mal;
  END IF;
END;
$verify_rollback$;

NOTIFY pgrst, 'reload schema';

COMMIT;
