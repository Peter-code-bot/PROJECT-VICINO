-- ===========================================================================
-- Comunidades: indices de las llaves foraneas, cursores compuestos y el sello
-- de la rechazada al sacar a alguien.
--
-- QUE CAMBIA, encima de 20261214120000_comunidades_organizadores.sql:
--   1. Nueve indices. Con ellos, cada llave foranea de una sola columna de las
--      seis tablas de organizadores, y las dos columnas de organizador de
--      communities, tienen un indice que empieza por ella (la regla de
--      20260827140000), y las paginas de asistentes y de vetados tienen el suyo.
--   2. asistentes_de_evento pagina por (created_at, user_id): recibe ademas
--      p_desde_user.
--   3. vetados_de_comunidad pagina por (vetado_at, user_id), de 1 a 50 por
--      pagina: recibe p_limite, p_desde y p_desde_user.
--   4. expulsar_miembro_comunidad sella la rechazada que registra despues de la
--      ultima solicitud resuelta de la persona en la comunidad.
-- No cambia ninguna tabla, columna, policy ni fila.
--
-- ORDEN. Primero esta migracion y despues la web que use los argumentos nuevos.
-- Las firmas nuevas reciben tambien las llamadas por nombre que no los llevan:
--   asistentes_de_evento(p_event_id, p_limite) y, en las paginas siguientes,
--   asistentes_de_evento(p_event_id, p_limite, p_desde);
--   vetados_de_comunidad(p_community_id);
--   expulsar_miembro_comunidad(p_community_id, p_user_id, p_vetar).
--
-- FRENO. Antes de cambiar nada comprueba que las tres funciones vivas son las
-- de 20261214120000 (md5 del cuerpo, sin \r). Si alguna es otra, se detiene sin
-- aplicar nada y hay que rehacer el cambio sobre la definicion viva. Si las
-- firmas nuevas ya existen, tambien se detiene: antes de volver a aplicarla hay
-- que correr su reversion.
--
-- QUE NOTA UNA PERSONA. En la primera pagina de asistentes, nada. La lista de
-- vetados llega de 50 en 50, del veto mas nuevo al mas viejo: una web que no
-- pide la pagina siguiente muestra los 50 mas nuevos.
--
-- Reversion: docs/rollback/20261221190000_comunidades_indices_y_cursores_rollback.sql
-- La reversion de 20261214120000 ya no se puede correr sola: devuelve
-- delete_user_data a como estaba antes de 20261215200000 y 20261217090500, y
-- quita estas funciones por su firma anterior. Para revertir 20261214120000 hay
-- que rehacer antes ese archivo a partir de los cuerpos vivos, y correr primero
-- la reversion de esta migracion.
-- ===========================================================================

SET LOCAL lock_timeout = '5s';

-- ===========================================================================
-- Freno: las tres funciones vivas son las de 20261214120000. Si no, aqui se
-- detiene sin aplicar nada.
-- ===========================================================================
DO $freno$
DECLARE
  v_firma text;
  f       record;
BEGIN
  FOREACH v_firma IN ARRAY ARRAY[
    'public.asistentes_de_evento(uuid, integer, timestamptz, uuid)',
    'public.vetados_de_comunidad(uuid, integer, timestamptz, uuid)'
  ] LOOP
    IF to_regprocedure(v_firma) IS NOT NULL THEN
      RAISE EXCEPTION 'FRENO: ya existe %: esta migracion, o una version anterior de ella, ya esta aplicada. No se aplica nada: antes de volver a aplicarla hay que correr su reversion (docs/rollback/20261221190000_comunidades_indices_y_cursores_rollback.sql).', v_firma;
    END IF;
  END LOOP;

  FOR f IN
    SELECT e.nombre, e.firma, e.esperado, p.oid, p.prosecdef,
           md5(replace(p.prosrc, chr(13) || chr(10), chr(10))) AS vivo,
           (SELECT count(*) FROM pg_catalog.pg_proc x
             WHERE x.pronamespace = 'public'::regnamespace AND x.proname = e.nombre) AS definiciones
      FROM (VALUES
        ('asistentes_de_evento',
         'public.asistentes_de_evento(uuid, integer, timestamptz)',
         '4ac55bc823539762774925a351838046'),
        ('vetados_de_comunidad',
         'public.vetados_de_comunidad(uuid)',
         '1106e35a41ea088e25399718a2bd24ea'),
        ('expulsar_miembro_comunidad',
         'public.expulsar_miembro_comunidad(uuid, uuid, boolean)',
         'e2ee7145cd41b11ba7d85a6ce7317b16')
      ) AS e(nombre, firma, esperado)
      LEFT JOIN pg_catalog.pg_proc p ON p.oid = to_regprocedure(e.firma)
  LOOP
    IF f.definiciones <> 1 THEN
      RAISE EXCEPTION 'FRENO: public.% tiene % definiciones y debe tener una, %. No se aplica nada.',
        f.nombre, f.definiciones, f.firma;
    END IF;
    IF f.oid IS NULL THEN
      RAISE EXCEPTION 'FRENO: falta %: la definicion viva tiene otra firma. No se aplica nada: hay que rehacer el cambio sobre la definicion viva.', f.firma;
    END IF;
    IF NOT f.prosecdef THEN
      RAISE EXCEPTION 'FRENO: % no es SECURITY DEFINER. No se aplica nada: hay que rehacer el cambio sobre la definicion viva.', f.firma;
    END IF;
    IF f.vivo IS DISTINCT FROM f.esperado THEN
      RAISE EXCEPTION 'FRENO: el cuerpo vivo de % es otro (md5 % y se esperaba %). No se aplica nada: hay que rehacer el cambio sobre la definicion viva.',
        f.firma, f.vivo, f.esperado;
    END IF;
  END LOOP;
END;
$freno$;

-- ===========================================================================
-- 1. Indices. Sin CONCURRENTLY: la migracion va en una transaccion y estas
-- tablas son chicas.
-- ===========================================================================

-- Las llaves foraneas (la regla de 20260827140000): por ellas buscan el
-- ON DELETE SET NULL y el CASCADE al borrar un perfil, y delete_user_data los
-- enlaces y los eventos de la persona. Las demas llaves de una sola columna de
-- estas tablas ya tienen el suyo.
create index if not exists idx_community_invites_creada_por
  on public.community_invites (creada_por);
create index if not exists idx_community_events_creado_por
  on public.community_events (creado_por);
create index if not exists idx_community_bans_user_id
  on public.community_bans (user_id);
create index if not exists idx_community_bans_vetado_por
  on public.community_bans (vetado_por);
create index if not exists idx_community_post_pins_fijada_por
  on public.community_post_pins (fijada_por);
-- Los dos de communities son parciales: sin organizador la columna vale NULL, y
-- el SET NULL busca por igualdad, que implica el predicado.
create index if not exists idx_communities_organizador_id
  on public.communities (organizador_id)
  where organizador_id is not null;
create index if not exists idx_communities_organizador_verificado_por
  on public.communities (organizador_verificado_por)
  where organizador_verificado_por is not null;

-- Las paginas: cada indice da el orden de su lista, y su recorrido puede empezar
-- en la tupla del cursor. El de asistentes_de_evento es (created_at, user_id) de
-- un evento; el de vetados_de_comunidad, (created_at DESC, user_id DESC) de una
-- comunidad, que es el suyo recorrido hacia atras.
create index if not exists idx_community_event_rsvps_evento
  on public.community_event_rsvps (event_id, created_at, user_id);
create index if not exists idx_community_bans_comunidad
  on public.community_bans (community_id, created_at, user_id);

-- ===========================================================================
-- 2. asistentes_de_evento: quienes marcaron "Asistire", solo para el mando. Sin
-- perfiles ocultos, con el nombre visible (profile_public_name), por orden de
-- llegada: (created_at, user_id). Limite de 1 a 100, 100 por omision. Un evento
-- que no existe, que el mando no ve o que esta oculto por moderacion da "Ese
-- evento no esta disponible.".
--
-- El cursor es (p_desde, p_desde_user): el created_at y el user_id de la ultima
-- fila de la pagina anterior. p_desde sin p_desde_user tambien vale, para los
-- clientes que mandan solo la hora: con NULL en el segundo lugar, la
-- comparacion de tuplas es verdadera si created_at es posterior a p_desde,
-- falsa si es anterior y NULL (la fila no sale) si es igual, asi que pagina por
-- la hora. p_desde_user sin p_desde da 22023 "Faltan datos.".
--
-- La comparacion va en forma de tupla, como en el muro (20260912200000): asi el
-- recorrido de idx_community_event_rsvps_evento puede empezar en el cursor.
--
-- La firma anterior se quita: PostgREST no puede elegir entre dos firmas que
-- aceptan la misma llamada.
-- ===========================================================================
drop function public.asistentes_de_evento(uuid, integer, timestamptz);

create or replace function public.asistentes_de_evento(
  p_event_id   uuid,
  p_limite     integer     default 100,
  p_desde      timestamptz default null,
  p_desde_user uuid        default null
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
  -- p_desde_user solo desempata dentro de p_desde: sin la hora no hay cursor.
  IF p_desde_user IS NOT NULL AND p_desde IS NULL THEN
    RAISE EXCEPTION 'Faltan datos.' USING ERRCODE = '22023';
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
       AND (p_desde IS NULL OR (r.created_at, r.user_id) > (p_desde, p_desde_user))
     ORDER BY r.created_at, r.user_id
     LIMIT LEAST(GREATEST(COALESCE(p_limite, 100), 1), 100);
END;
$function$;

comment on function public.asistentes_de_evento(uuid, integer, timestamptz, uuid) is
  'Quienes marcaron "Asistire" en un evento, solo para su mando (owner o moderador; 42501 si no): user_id, nombre visible (profile_public_name), foto y created_at, sin perfiles ocultos, por (created_at, user_id). Pagina con p_desde y p_desde_user (created_at y user_id de la ultima fila anterior); p_desde sin p_desde_user pagina por la hora, para los clientes que mandan solo la hora, y p_desde_user sin p_desde da 22023. Limite de 1 a 100, 100 por omision. Evento inexistente, que no se ve u oculto por moderacion: P0002.';

revoke all on function public.asistentes_de_evento(uuid, integer, timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.asistentes_de_evento(uuid, integer, timestamptz, uuid) to authenticated;

-- ===========================================================================
-- 3. vetados_de_comunidad: los vetados de una comunidad, solo para el mando:
-- user_id, nombre visible (profile_public_name), foto y vetado_at, del veto mas
-- nuevo al mas viejo. Sin perfiles ocultos: una cuenta oculta no aparece en
-- listas nuevas (su veto sigue). Nunca dice quien veto.
--
-- Por paginas de 1 a 50, 50 por omision. El cursor es (p_desde, p_desde_user),
-- el vetado_at y el user_id de la ultima fila de la pagina anterior: los dos o
-- ninguno (22023 "Faltan datos."). user_id desempata en el mismo sentido que
-- vetado_at, (created_at DESC, user_id DESC), para que la tupla del cursor siga
-- el orden de la lista y la sirva idx_community_bans_comunidad.
-- ===========================================================================
drop function public.vetados_de_comunidad(uuid);

create or replace function public.vetados_de_comunidad(
  p_community_id uuid,
  p_limite       integer     default 50,
  p_desde        timestamptz default null,
  p_desde_user   uuid        default null
)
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
  -- El cursor va completo o no va.
  IF (p_desde IS NULL) <> (p_desde_user IS NULL) THEN
    RAISE EXCEPTION 'Faltan datos.' USING ERRCODE = '22023';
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
       AND (p_desde IS NULL OR (b.created_at, b.user_id) < (p_desde, p_desde_user))
     ORDER BY b.created_at DESC, b.user_id DESC
     LIMIT LEAST(GREATEST(COALESCE(p_limite, 50), 1), 50);
END;
$function$;

comment on function public.vetados_de_comunidad(uuid, integer, timestamptz, uuid) is
  'Los vetados de una comunidad, solo para su mando (owner o moderador; 42501 si no): user_id, nombre visible (profile_public_name), foto y vetado_at (cuando se veto), por (vetado_at, user_id) descendente. Pagina con el par p_desde y p_desde_user (vetado_at y user_id de la ultima fila anterior), los dos o ninguno (22023 si va uno solo); limite de 1 a 50, 50 por omision. Sin perfiles ocultos. No dice quien veto.';

revoke all on function public.vetados_de_comunidad(uuid, integer, timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.vetados_de_comunidad(uuid, integer, timestamptz, uuid) to authenticated;

-- ===========================================================================
-- 4. expulsar_miembro_comunidad: el mando saca a alguien, con el orden, las
-- llaves, los permisos y la respuesta de 20261214120000 (6.1). La rechazada que
-- registra queda como la ultima solicitud resuelta de la persona en la
-- comunidad, que es la que mira solicitud_aceptada_vigente.
-- ===========================================================================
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
  --
  -- La rechazada queda como la ultima resuelta de la persona en la comunidad:
  -- se sella en GREATEST(now(), su ultima resolved_at + 1 microsegundo), sin
  -- depender de la hora a la que empezo cada transaccion. Se lee con las dos
  -- llaves tomadas.
  IF v_privada OR public.solicitud_aceptada_vigente(p_community_id, p_user_id) THEN
    INSERT INTO public.community_join_requests
           (community_id, user_id, status, resolved_at, resolved_by)
    VALUES (p_community_id, p_user_id, 'rechazada',
            GREATEST(now(),
                     (SELECT max(r.resolved_at)
                        FROM public.community_join_requests r
                       WHERE r.community_id = p_community_id
                         AND r.user_id      = p_user_id) + interval '1 microsecond'),
            v_viewer);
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
  'El mando saca a alguien de su comunidad (D6) y recibe {expulsado: true, vetado}. El dueno saca a cualquiera menos a si mismo; un moderador solo a member; al dueno no lo saca nadie. Orden: sesion, datos (22023), cuenta no suspendida, no a si mismo (22023), llave comunidad:membresia:<persona>, sus enlaces activos en la comunidad (FOR UPDATE por id) y despues la llave comunidad:mando:<comunidad>, comunidad inexistente (P0002), sin mando (42501), la persona no es miembro activo (P0002), su rol (42501). Pone left_at y role = member (los triggers sueltan sus asistencias a eventos que no han terminado y bajan miembros_count), revoca esos enlaces (revocada_at = now(); los ya revocados conservan su fecha), cancela sus pendientes en esa comunidad resueltas por quien saca, registra una rechazada ya resuelta que quita el pase si la comunidad es privada o si la persona tiene un pase vigente (solicitud_aceptada_vigente, aunque hoy sea publica), sellada en GREATEST(now(), la ultima resolved_at de la persona en la comunidad + 1 microsegundo) para que sea su ultima resuelta, y con p_vetar (por omision true) agrega el veto en la misma transaccion. vetado dice si la persona queda vetada. Funciona con la comunidad en cualquier estado. No avisa a nadie.';

revoke all on function public.expulsar_miembro_comunidad(uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.expulsar_miembro_comunidad(uuid, uuid, boolean) to authenticated;

-- ===========================================================================
-- 5. Comprobaciones. Si algo no quedo como dice la cabecera, se detiene con
-- VERIFY y no se aplica nada.
-- ===========================================================================
DO $verify$
DECLARE
  f     record;
  v_mal text;
BEGIN
  -- Las tres funciones: una sola definicion, con su firma, SECURITY DEFINER, su
  -- search_path y solo para authenticated.
  FOR f IN
    SELECT e.nombre, e.firma, e.ruta, p.oid, p.prosecdef, p.proconfig,
           (SELECT count(*) FROM pg_catalog.pg_proc x
             WHERE x.pronamespace = 'public'::regnamespace AND x.proname = e.nombre) AS definiciones
      FROM (VALUES
        ('asistentes_de_evento',
         'public.asistentes_de_evento(uuid, integer, timestamptz, uuid)', 'search_path=public'),
        ('vetados_de_comunidad',
         'public.vetados_de_comunidad(uuid, integer, timestamptz, uuid)', 'search_path=""'),
        ('expulsar_miembro_comunidad',
         'public.expulsar_miembro_comunidad(uuid, uuid, boolean)', 'search_path=""')
      ) AS e(nombre, firma, ruta)
      LEFT JOIN pg_catalog.pg_proc p ON p.oid = to_regprocedure(e.firma)
  LOOP
    IF f.definiciones <> 1 THEN
      RAISE EXCEPTION 'VERIFY: public.% tiene % definiciones y debe tener una, %', f.nombre, f.definiciones, f.firma;
    END IF;
    IF f.oid IS NULL THEN
      RAISE EXCEPTION 'VERIFY: falta %', f.firma;
    END IF;
    IF NOT f.prosecdef THEN
      RAISE EXCEPTION 'VERIFY: % no es SECURITY DEFINER', f.firma;
    END IF;
    IF NOT COALESCE(f.proconfig @> ARRAY[f.ruta], false) THEN
      RAISE EXCEPTION 'VERIFY: % no tiene %', f.firma, f.ruta;
    END IF;
    IF has_function_privilege('public', f.oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'VERIFY: PUBLIC ejecuta %', f.firma;
    END IF;
    IF has_function_privilege('anon', f.oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'VERIFY: anon ejecuta %', f.firma;
    END IF;
    IF NOT has_function_privilege('authenticated', f.oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'VERIFY: authenticated no ejecuta %', f.firma;
    END IF;
  END LOOP;

  -- La regla de 20260827140000 sobre las seis tablas y las dos columnas de
  -- organizador: toda llave foranea de una sola columna tiene un indice que
  -- empieza por ella, parcial o no. ::regclass falla si una tabla no existe, asi
  -- que un nombre mal escrito no la saca de la regla.
  SELECT string_agg(format('%s.%s', t.relname, a.attname), ', ' ORDER BY t.relname, a.attname)
    INTO v_mal
    FROM pg_catalog.pg_constraint c
    JOIN pg_catalog.pg_class t ON t.oid = c.conrelid
    JOIN pg_catalog.pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
   WHERE c.contype = 'f'
     AND array_length(c.conkey, 1) = 1
     AND (c.conrelid IN ('public.community_invites'::regclass,
                         'public.community_invite_redemptions'::regclass,
                         'public.community_events'::regclass,
                         'public.community_event_rsvps'::regclass,
                         'public.community_bans'::regclass,
                         'public.community_post_pins'::regclass)
          OR (c.conrelid = 'public.communities'::regclass
              AND a.attname IN ('organizador_id', 'organizador_verificado_por')))
     AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_index i
                      WHERE i.indrelid = c.conrelid AND i.indkey[0] = c.conkey[1]);
  IF v_mal IS NOT NULL THEN
    RAISE EXCEPTION 'VERIFY: llaves foraneas sin un indice que empiece por ellas: %', v_mal;
  END IF;

  -- Los nueve indices: en su tabla, con esas columnas en ese orden, con su
  -- predicado los dos parciales, y validos.
  FOR f IN
    SELECT e.indice, e.esperado,
           (SELECT format('%s (%s)%s%s', t.relname,
                          (SELECT string_agg(pg_get_indexdef(i.indexrelid, n, true), ', ' ORDER BY n)
                             FROM generate_series(1, i.indnkeyatts) n),
                          ' where ' || pg_get_expr(i.indpred, i.indrelid, true),
                          CASE WHEN NOT i.indisvalid THEN ' no valido' END)
              FROM pg_catalog.pg_index i
              JOIN pg_catalog.pg_class t ON t.oid = i.indrelid
             WHERE i.indexrelid = to_regclass('public.' || e.indice)) AS vivo
      FROM (VALUES
        ('idx_community_invites_creada_por',
         'community_invites (creada_por)'),
        ('idx_community_events_creado_por',
         'community_events (creado_por)'),
        ('idx_community_event_rsvps_evento',
         'community_event_rsvps (event_id, created_at, user_id)'),
        ('idx_community_bans_user_id',
         'community_bans (user_id)'),
        ('idx_community_bans_vetado_por',
         'community_bans (vetado_por)'),
        ('idx_community_bans_comunidad',
         'community_bans (community_id, created_at, user_id)'),
        ('idx_community_post_pins_fijada_por',
         'community_post_pins (fijada_por)'),
        ('idx_communities_organizador_id',
         'communities (organizador_id) where organizador_id IS NOT NULL'),
        ('idx_communities_organizador_verificado_por',
         'communities (organizador_verificado_por) where organizador_verificado_por IS NOT NULL')
      ) AS e(indice, esperado)
  LOOP
    IF f.vivo IS DISTINCT FROM f.esperado THEN
      RAISE EXCEPTION 'VERIFY: el indice public.% es % y debe ser %',
        f.indice, COALESCE(f.vivo, 'ninguno'), f.esperado;
    END IF;
  END LOOP;
END;
$verify$;

NOTIFY pgrst, 'reload schema';
