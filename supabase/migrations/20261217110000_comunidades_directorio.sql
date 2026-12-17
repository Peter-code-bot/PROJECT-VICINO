-- Comunidades, fase 2: directorio de comercios.
--
-- Dentro de una comunidad, la lista de los miembros que ACEPTARON aparecer,
-- cada uno con los datos publicos de su tienda (nombre visible, foto,
-- categoria) y, aparte, sus ultimas publicaciones visibles. Pensado para los
-- organizadores con cientos de comercios (400 o mas por comunidad).
--
-- Change de OpenSpec de la fase 1: openspec/changes/2026-12-06-comunidades-organizadores/
-- (proposal.md, "fuera de este change": directorio de expositores con su
-- tienda). Regla de consentimiento: el directorio es solo de quien acepta
-- aparecer, con los datos publicos de su tienda.
--
-- ---------------------------------------------------------------------------
-- COMO SE APLICA
--
-- Una sola migracion y una sola transaccion: scripts/apply-migration.mjs
-- envuelve el archivo entero junto con su fila del ledger, asi que aqui no hay
-- BEGIN ni COMMIT. Es idempotente (add column if not exists, create or
-- replace, drop trigger if exists antes de crear): aplicarla dos veces no
-- falla. Exige 20261214120000_comunidades_organizadores (community_bans).
-- Reversion: docs/rollback/20261216120000_comunidades_directorio_rollback.sql.
--
-- El archivo va por secciones:
--   0. Cabecera: lock_timeout y preflight.
--   1. community_members.en_directorio (apagado por omision) y el trigger que
--      lo apaga al salir de la comunidad.
--   2. Escribir: aparecer_en_directorio_comunidad (la persona, solo la suya).
--   3. Leer: estado_directorio_comunidad (total y mi estado) y
--      comercios_de_comunidad (paginada).
--   4. Productos: productos_de_comercios, SECURITY INVOKER, por la RLS de
--      products_services (la misma lectura publica de siempre).
--   Al final: una sola firma por funcion, la verificacion (DO $verify$) y el
--   aviso a PostgREST (NOTIFY).
--
-- ---------------------------------------------------------------------------
-- LA IDEA DE PRIVACIDAD
--
-- - Consentimiento: nadie aparece sin encenderlo. La columna nace en false
--   para todas las filas, y se apaga sola cuando la persona sale (por su
--   cuenta, expulsada o vetada): si vuelve a entrar, tiene que aceptarlo otra
--   vez.
-- - Quien lee: solo un miembro activo de la comunidad viva, o un admin de
--   VICINO. anon no ejecuta ninguna de las funciones nuevas. Un no miembro,
--   aunque la comunidad sea publica, recibe 42501.
-- - Que sale de cada comercio: user_id (para enlazar a /vendedor/<id>),
--   nombre visible (profile_public_name), foto, categoria_negocio y
--   trust_level. Nada de su rol en la comunidad, de cuando entro ni de
--   contacto.
-- - Quien NO sale aunque haya aceptado: cuentas ocultas o suspendidas
--   (profiles.is_hidden), quien ya no tiene modo vendedor, quien tiene bloqueo
--   con quien mira (en cualquier sentido), quien salio y quien tiene veto en
--   la comunidad (community_bans; el veto ya impide una fila activa, aqui se
--   vuelve a mirar).
-- - El padron (community_members) sigue igual: la policy de la fase 1 solo
--   deja leer la fila propia y, al mando, las de su comunidad. La columna
--   nueva no se concede para escribir: solo cambia por la RPC de la seccion 2.
-- - Productos: productos_de_comercios es SECURITY INVOKER, asi que pasa por la
--   policy block_aware_products_select de products_services (disponible, no
--   oculta, perfil del vendedor no oculto, sin bloqueo). Ademas exige
--   'disponible' y no oculta para todos, tambien para el dueno y los admins,
--   que la policy si dejaria ver.
--
-- ORDEN DE LLAVES: aparecer_en_directorio_comunidad toma
-- comunidad:membresia:<quien> (la misma que alternar, canjear y sacar) y
-- despues escribe su fila de community_members. Solo cambia en_directorio, que
-- no dispara ningun trigger (todos miran left_at), asi que no toca
-- communities ni eventos. Las lecturas no toman llaves.
-- ---------------------------------------------------------------------------

-- Ningun ALTER se queda esperando un candado: si no lo consigue en 5 s, la
-- migracion entera aborta en vez de hacer fila delante del trafico.
SET LOCAL lock_timeout = '5s';

-- ===========================================================================
-- 0. PREFLIGHT: lo que esta migracion usa tiene que existir. Si falta algo,
--    no toca nada.
-- ===========================================================================
DO $preflight$
DECLARE
  v_faltan text[];
BEGIN
  SELECT array_agg(f ORDER BY f) INTO v_faltan
    FROM unnest(ARRAY[
      'public.es_miembro_de_comunidad(uuid)',
      'public.profile_public_name(text, boolean, text, text)',
      'public.has_role(uuid, public.app_role)',
      'vicino_guard.cuenta_suspendida()',
      'vicino_guard.bloqueados_conmigo()'
    ]) AS f
   WHERE to_regprocedure(f) IS NULL;

  IF v_faltan IS NOT NULL THEN
    RAISE EXCEPTION 'PREFLIGHT: faltan funciones: %', array_to_string(v_faltan, ', ')
      USING ERRCODE = '42883';
  END IF;

  IF to_regclass('public.community_members') IS NULL
     OR to_regclass('public.community_bans') IS NULL
     OR to_regclass('public.products_services') IS NULL
     OR to_regclass('public.product_categories') IS NULL
     OR to_regclass('public.categories') IS NULL THEN
    RAISE EXCEPTION 'PREFLIGHT: faltan tablas (community_members, community_bans de 20261214120000, products_services, product_categories o categories)'
      USING ERRCODE = '42P01';
  END IF;
END
$preflight$;


-- ===========================================================================
-- 1. CONSENTIMIENTO: community_members.en_directorio
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- 1.1 La columna. NOT NULL con default constante: Postgres la agrega sin
-- reescribir la tabla, y todas las filas que ya existen quedan en false.
-- community_members tiene SELECT de tabla para authenticated (la policy solo
-- deja ver la fila propia y, al mando, el padron de su comunidad): leerla es
-- tan privado como el padron. No hay INSERT ni UPDATE de cliente.
-- ---------------------------------------------------------------------------
alter table public.community_members
  add column if not exists en_directorio boolean not null default false;

comment on column public.community_members.en_directorio is
  'La persona acepto aparecer en el directorio de comercios de esta comunidad (fase 2). Nace en false, solo la cambia aparecer_en_directorio_comunidad y se apaga sola al salir (trigger directorio_se_apaga_al_salir).';

-- ---------------------------------------------------------------------------
-- 1.2 Salir apaga el consentimiento. BEFORE UPDATE OF left_at, solo cuando la
-- fila pasa de activa a salida: por alternar, por una expulsion o por un
-- veto. Una fila que vuelve (left_at a null) entra con lo que ya tenia, que
-- es false. No escribe otra tabla.
-- ---------------------------------------------------------------------------
create or replace function public.comunidad_salida_apaga_directorio()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
BEGIN
  NEW.en_directorio := false;
  RETURN NEW;
END;
$function$;

comment on function public.comunidad_salida_apaga_directorio() is
  'BEFORE UPDATE OF left_at en community_members (trigger directorio_se_apaga_al_salir), solo cuando la fila pasa de activa a salida: pone en_directorio en false, para que volver a entrar pida aceptar el directorio otra vez. No concedida a nadie.';

revoke all on function public.comunidad_salida_apaga_directorio() from public, anon, authenticated;

drop trigger if exists directorio_se_apaga_al_salir on public.community_members;
create trigger directorio_se_apaga_al_salir
  before update of left_at on public.community_members
  for each row
  when (old.left_at is null and new.left_at is not null)
  execute function public.comunidad_salida_apaga_directorio();


-- ===========================================================================
-- 2. ESCRIBIR
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- 2.1 aparecer_en_directorio_comunidad: la persona enciende (p_aparecer true)
-- o apaga (false) SU aparicion en el directorio de una comunidad y recibe
-- {aparezco}. Estado deseado, no un alternar: un doble toque no apaga.
--
-- Orden: sesion; datos (22023); encender exige cuenta no suspendida (42501);
-- llave comunidad:membresia:<quien>; la comunidad existe (P0002); encender
-- exige la comunidad viva (P0002) y modo vendedor (22023); la persona es
-- miembro activo (42501). Apagar funciona con la comunidad en cualquier
-- estado y con la cuenta suspendida: retirar el consentimiento nunca se
-- niega. Repetir no falla.
-- ---------------------------------------------------------------------------
create or replace function public.aparecer_en_directorio_comunidad(p_community_id uuid, p_aparecer boolean)
returns jsonb
language plpgsql
volatile security definer
set search_path to ''
as $function$
DECLARE
  v_viewer UUID;
  v_vivo   BOOLEAN;
  v_fila   UUID;
BEGIN
  v_viewer := (SELECT auth.uid());
  IF v_viewer IS NULL THEN
    RAISE EXCEPTION 'Necesitas iniciar sesion.' USING ERRCODE = '42501';
  END IF;
  IF p_community_id IS NULL OR p_aparecer IS NULL THEN
    RAISE EXCEPTION 'Faltan datos.' USING ERRCODE = '22023';
  END IF;
  IF p_aparecer AND (SELECT vicino_guard.cuenta_suspendida()) THEN
    RAISE EXCEPTION 'Tu cuenta esta suspendida.' USING ERRCODE = '42501';
  END IF;

  -- La misma llave que entrar, salir y sacar: un cambio en paralelo con una
  -- salida hace fila, y la salida siempre deja el consentimiento apagado.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('comunidad:membresia:' || v_viewer::text, 0));

  SELECT (c.is_hidden = false AND c.archived_at IS NULL)
    INTO v_vivo
    FROM public.communities c
   WHERE c.id = p_community_id;
  IF NOT FOUND OR (p_aparecer AND NOT v_vivo) THEN
    RAISE EXCEPTION 'Esa comunidad no esta disponible.' USING ERRCODE = 'P0002';
  END IF;

  IF p_aparecer AND NOT EXISTS (SELECT 1
                                  FROM public.profiles pf
                                 WHERE pf.id = v_viewer
                                   AND pf.es_vendedor IS TRUE) THEN
    RAISE EXCEPTION 'Activa tu modo vendedor para aparecer en el directorio.' USING ERRCODE = '22023';
  END IF;

  UPDATE public.community_members m
     SET en_directorio = p_aparecer
   WHERE m.community_id = p_community_id
     AND m.user_id      = v_viewer
     AND m.left_at IS NULL
  RETURNING m.user_id INTO v_fila;

  IF v_fila IS NULL THEN
    RAISE EXCEPTION 'Unete a la comunidad para aparecer en su directorio.' USING ERRCODE = '42501';
  END IF;

  RETURN jsonb_build_object('aparezco', p_aparecer);
END;
$function$;

comment on function public.aparecer_en_directorio_comunidad(uuid, boolean) is
  'La persona enciende (p_aparecer true) o apaga (false) su aparicion en el directorio de comercios de una comunidad y recibe {aparezco}. Solo su propia fila. Orden: sesion (42501), datos (22023), encender con cuenta suspendida (42501), llave comunidad:membresia:<quien>, comunidad inexistente (P0002), encender en una comunidad oculta o archivada (P0002), encender sin modo vendedor (22023), no es miembro activo (42501). Apagar se permite siempre que haya fila activa. Solo escribe community_members.en_directorio, que no dispara triggers.';

revoke all on function public.aparecer_en_directorio_comunidad(uuid, boolean) from public, anon, authenticated;
grant execute on function public.aparecer_en_directorio_comunidad(uuid, boolean) to authenticated;


-- ===========================================================================
-- 3. LEER
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- 3.1 comunidad_exige_directorio: la puerta de las dos lecturas. Lanza si
-- quien mira no puede leer el directorio de esa comunidad; si puede, no
-- devuelve nada.
--
-- Orden: sesion (42501); datos (22023); un admin de VICINO lee cualquier
-- comunidad que exista (P0002 si no); para los demas la comunidad tiene que
-- existir y estar viva (P0002) y quien mira tiene que ser miembro activo
-- (42501), aunque la comunidad sea publica. No concedida a nadie: solo la
-- llaman las dos lecturas, que son SECURITY DEFINER.
-- ---------------------------------------------------------------------------
create or replace function public.comunidad_exige_directorio(p_community_id uuid)
returns void
language plpgsql
stable security definer
set search_path to ''
as $function$
DECLARE
  v_viewer UUID;
  v_vivo   BOOLEAN;
BEGIN
  v_viewer := (SELECT auth.uid());
  IF v_viewer IS NULL THEN
    RAISE EXCEPTION 'Necesitas iniciar sesion.' USING ERRCODE = '42501';
  END IF;
  IF p_community_id IS NULL THEN
    RAISE EXCEPTION 'Faltan datos.' USING ERRCODE = '22023';
  END IF;

  SELECT (c.is_hidden = false AND c.archived_at IS NULL)
    INTO v_vivo
    FROM public.communities c
   WHERE c.id = p_community_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Esa comunidad no esta disponible.' USING ERRCODE = 'P0002';
  END IF;

  IF public.has_role(v_viewer, 'admin'::public.app_role) IS TRUE THEN
    RETURN;
  END IF;

  IF NOT v_vivo THEN
    RAISE EXCEPTION 'Esa comunidad no esta disponible.' USING ERRCODE = 'P0002';
  END IF;
  IF public.es_miembro_de_comunidad(p_community_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'Unete a la comunidad para ver sus comercios.' USING ERRCODE = '42501';
  END IF;
END;
$function$;

comment on function public.comunidad_exige_directorio(uuid) is
  'Puerta de las lecturas del directorio de comercios. Lanza 42501 sin sesion, 22023 sin comunidad, P0002 si la comunidad no existe; un admin de VICINO pasa con la comunidad en cualquier estado; los demas necesitan la comunidad viva (P0002) y ser miembro activo (42501), aunque sea publica. No concedida a nadie.';

revoke all on function public.comunidad_exige_directorio(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3.2 estado_directorio_comunidad: una fila para pintar la seccion.
--   total: comercios que quien mira ve en el directorio (la misma regla que
--     comercios_de_comunidad, con sus bloqueos).
--   aparezco: la fila activa de quien mira tiene en_directorio encendido.
--   puedo_aparecer: quien mira tiene modo vendedor y su cuenta no esta oculta
--     (para ofrecer o no el interruptor).
-- ---------------------------------------------------------------------------
create or replace function public.estado_directorio_comunidad(p_community_id uuid)
returns table (total integer, aparezco boolean, puedo_aparecer boolean)
language plpgsql
stable security definer
set search_path to ''
as $function$
DECLARE
  v_viewer     UUID;
  v_bloqueados UUID[];
BEGIN
  PERFORM public.comunidad_exige_directorio(p_community_id);
  v_viewer     := (SELECT auth.uid());
  v_bloqueados := (SELECT vicino_guard.bloqueados_conmigo());

  RETURN QUERY
    SELECT
      (SELECT count(*)
         FROM public.community_members m
         JOIN public.profiles pf ON pf.id = m.user_id
        WHERE m.community_id = p_community_id
          AND m.left_at IS NULL
          AND m.en_directorio
          AND pf.is_hidden = false
          AND pf.es_vendedor IS TRUE
          AND NOT (m.user_id = ANY (v_bloqueados))
          AND NOT EXISTS (SELECT 1
                            FROM public.community_bans b
                           WHERE b.community_id = m.community_id
                             AND b.user_id      = m.user_id))::integer,
      COALESCE((SELECT m.en_directorio
                  FROM public.community_members m
                 WHERE m.community_id = p_community_id
                   AND m.user_id      = v_viewer
                   AND m.left_at IS NULL), false),
      EXISTS (SELECT 1
                FROM public.profiles pf
               WHERE pf.id = v_viewer
                 AND pf.es_vendedor IS TRUE
                 AND pf.is_hidden = false);
END;
$function$;

comment on function public.estado_directorio_comunidad(uuid) is
  'Una fila del directorio de comercios para quien mira: total (comercios visibles con la regla de comercios_de_comunidad), aparezco (su propia fila activa tiene en_directorio) y puedo_aparecer (modo vendedor y cuenta no oculta). Pasa por comunidad_exige_directorio: solo miembros activos de la comunidad viva, o un admin de VICINO.';

revoke all on function public.estado_directorio_comunidad(uuid) from public, anon, authenticated;
grant execute on function public.estado_directorio_comunidad(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 3.3 comercios_de_comunidad: una pagina del directorio, por nombre visible
-- (en minusculas) y user_id. El cursor es la ultima fila de la pagina
-- anterior: p_despues_nombre = su nombre_orden y p_despues_id = su user_id;
-- los dos o ninguno (22023). p_limite va de 1 a 50 (por omision 30); fuera de
-- eso se acota.
--
-- Solo salen miembros activos con en_directorio encendido, perfil no oculto,
-- modo vendedor, sin bloqueo con quien mira y sin veto en la comunidad. Solo
-- datos publicos de la tienda. Un cambio de nombre entre paginas puede mover
-- a alguien de lugar: es un directorio, no un registro.
-- ---------------------------------------------------------------------------
create or replace function public.comercios_de_comunidad(
  p_community_id   uuid,
  p_despues_nombre text default null,
  p_despues_id     uuid default null,
  p_limite         integer default 30
)
returns table (
  user_id           uuid,
  nombre            text,
  nombre_orden      text,
  foto              text,
  categoria_negocio text,
  trust_level       text
)
language plpgsql
stable security definer
set search_path to ''
as $function$
DECLARE
  v_limite     INTEGER;
  v_bloqueados UUID[];
BEGIN
  PERFORM public.comunidad_exige_directorio(p_community_id);
  IF (p_despues_nombre IS NULL) <> (p_despues_id IS NULL) THEN
    RAISE EXCEPTION 'Faltan datos.' USING ERRCODE = '22023';
  END IF;

  v_limite     := least(greatest(COALESCE(p_limite, 30), 1), 50);
  v_bloqueados := (SELECT vicino_guard.bloqueados_conmigo());

  RETURN QUERY
    SELECT x.uid, x.visible, x.orden, x.foto_tienda, x.categoria, x.nivel
      FROM (SELECT m.user_id AS uid,
                   public.profile_public_name(pf.nombre, pf.es_vendedor, pf.seller_type, pf.nombre_negocio) AS visible,
                   lower(public.profile_public_name(pf.nombre, pf.es_vendedor, pf.seller_type, pf.nombre_negocio)) AS orden,
                   pf.foto AS foto_tienda,
                   pf.categoria_negocio AS categoria,
                   pf.trust_level::text AS nivel
              FROM public.community_members m
              JOIN public.profiles pf ON pf.id = m.user_id
             WHERE m.community_id = p_community_id
               AND m.left_at IS NULL
               AND m.en_directorio
               AND pf.is_hidden = false
               AND pf.es_vendedor IS TRUE
               AND NOT (m.user_id = ANY (v_bloqueados))
               AND NOT EXISTS (SELECT 1
                                 FROM public.community_bans b
                                WHERE b.community_id = m.community_id
                                  AND b.user_id      = m.user_id)) x
     WHERE p_despues_id IS NULL
        OR (x.orden, x.uid) > (p_despues_nombre, p_despues_id)
     ORDER BY x.orden, x.uid
     LIMIT v_limite;
END;
$function$;

comment on function public.comercios_de_comunidad(uuid, text, uuid, integer) is
  'Una pagina del directorio de comercios de una comunidad: user_id, nombre (profile_public_name), nombre_orden (cursor), foto, categoria_negocio y trust_level, por nombre_orden y user_id. Cursor (p_despues_nombre, p_despues_id): los dos o ninguno (22023). p_limite acotado a 1..50, 30 por omision. Solo miembros activos con en_directorio, perfil no oculto, modo vendedor, sin bloqueo con quien mira y sin veto. Pasa por comunidad_exige_directorio: solo miembros activos de la comunidad viva, o un admin de VICINO.';

revoke all on function public.comercios_de_comunidad(uuid, text, uuid, integer) from public, anon, authenticated;
grant execute on function public.comercios_de_comunidad(uuid, text, uuid, integer) to authenticated;


-- ===========================================================================
-- 4. PRODUCTOS
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- 4.1 productos_de_comercios: las ultimas publicaciones de cada comercio de
-- una lista, para pintar la vista previa del directorio en una sola llamada.
--
-- SECURITY INVOKER a proposito: corre con los privilegios de quien llama, asi
-- que products_services, product_categories y categories pasan por su RLS y
-- sus grants de siempre (la misma lectura que /vendedor/<id>). No devuelve
-- nada que esa persona no pudiera leer ya con un SELECT. Ademas exige
-- estatus 'disponible' y no oculta, para todos.
--
-- p_creadores: a lo mas 50 distintos (el resto se ignora); p_por_comercio de
-- 1 a 6, 3 por omision. Por comercio, de la mas nueva a la mas vieja.
-- categoria_slug es el slug de la categoria principal, si la hay (la ruta de
-- la ficha es /<categoria_slug o categoria>/<slug>).
-- ---------------------------------------------------------------------------
create or replace function public.productos_de_comercios(
  p_creadores    uuid[],
  p_por_comercio integer default 3
)
returns table (
  id               uuid,
  creador_id       uuid,
  titulo           text,
  precio           numeric,
  modo_precio      text,
  imagen_principal text,
  categoria        text,
  categoria_slug   text,
  slug             text
)
language sql
stable security invoker
set search_path to ''
as $function$
  select p.id, p.creador_id, p.titulo, p.precio, p.modo_precio, p.imagen_principal, p.categoria,
         (select c.slug
            from public.product_categories pc
            join public.categories c on c.id = pc.categoria_id
           where pc.product_id = p.id
             and pc.is_primary
           limit 1),
         p.slug
    from (select distinct u.creador
            from unnest(p_creadores) as u(creador)
           where u.creador is not null
           limit 50) k
    cross join lateral (
      select ps.id, ps.creador_id, ps.titulo, ps.precio, ps.modo_precio, ps.imagen_principal,
             ps.categoria, ps.slug, ps.created_at
        from public.products_services ps
       where ps.creador_id = k.creador
         and ps.estatus = 'disponible'
         and ps.is_hidden = false
       order by ps.created_at desc nulls last, ps.id desc
       limit least(greatest(coalesce(p_por_comercio, 3), 1), 6)
    ) p
   where (select auth.uid()) is not null
   order by p.creador_id, p.created_at desc nulls last, p.id desc;
$function$;

comment on function public.productos_de_comercios(uuid[], integer) is
  'Vista previa de productos para el directorio de comercios: hasta p_por_comercio (1..6, 3 por omision) publicaciones disponibles y no ocultas de cada uno de hasta 50 creadores distintos, de la mas nueva a la mas vieja, con categoria_slug de la categoria principal. SECURITY INVOKER: products_services, product_categories y categories pasan por la RLS y los grants de quien llama, asi que no devuelve nada que no pudiera leer ya. Sin sesion, cero filas.';

revoke all on function public.productos_de_comercios(uuid[], integer) from public, anon, authenticated;
grant execute on function public.productos_de_comercios(uuid[], integer) to authenticated;


-- ===========================================================================
-- Una sola firma por funcion (PGRST203 si hubiera dos).
-- ===========================================================================
DO $sin_sobrecargas$
DECLARE
  v_mal text;
BEGIN
  SELECT string_agg(u.nombre || ' x' || u.n, ', ' ORDER BY u.nombre) INTO v_mal
    FROM (SELECT f.nombre,
                 (SELECT count(*)
                    FROM pg_catalog.pg_proc p
                   WHERE p.pronamespace = 'public'::regnamespace
                     AND p.proname = f.nombre) AS n
            FROM unnest(ARRAY[
              'comunidad_salida_apaga_directorio', 'aparecer_en_directorio_comunidad',
              'comunidad_exige_directorio', 'estado_directorio_comunidad',
              'comercios_de_comunidad', 'productos_de_comercios'
            ]) AS f(nombre)) u
   WHERE u.n <> 1;

  IF v_mal IS NOT NULL THEN
    RAISE EXCEPTION 'SOBRECARGAS: cada funcion de esta migracion tiene que tener una sola firma (PGRST203): %',
      v_mal;
  END IF;
END
$sin_sobrecargas$;


-- ===========================================================================
-- VERIFICACION. Si algo no es como promete la cabecera, la migracion entera
-- aborta con "VERIFY: <que no esta>".
--   - community_members.en_directorio existe, boolean, NOT NULL, default
--     false; anon no tiene ningun privilegio sobre ella y authenticated no la
--     escribe (ni INSERT ni UPDATE).
--   - community_members sigue con RLS y sin privilegios de anon.
--   - Cada funcion: existe; PUBLIC y anon no la ejecutan; authenticated
--     ejecuta las RPC y nada mas; search_path fijo; SECURITY DEFINER todas
--     menos productos_de_comercios, que tiene que ser INVOKER (si fuera
--     DEFINER se saltaria la RLS de products_services).
--   - El trigger directorio_se_apaga_al_salir existe, encendido, BEFORE
--     UPDATE por fila, con su funcion.
-- ===========================================================================
DO $verify$
DECLARE
  v_rol        text;
  v_privilegio text;
  v_firma      text;
  v_quien      text;
  v_definer    boolean;
  v_proc       oid;
  v_trg        record;
BEGIN
  -- La columna.
  IF NOT EXISTS (SELECT 1
                   FROM pg_catalog.pg_attribute t
                   LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = t.attrelid AND d.adnum = t.attnum
                  WHERE t.attrelid = 'public.community_members'::regclass
                    AND t.attname = 'en_directorio'
                    AND NOT t.attisdropped
                    AND t.atttypid = 'boolean'::regtype
                    AND t.attnotnull
                    AND pg_get_expr(d.adbin, d.adrelid) = 'false') THEN
    RAISE EXCEPTION 'VERIFY: falta public.community_members.en_directorio boolean not null default false';
  END IF;
  FOREACH v_privilegio IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'REFERENCES'] LOOP
    IF has_column_privilege('anon', 'public.community_members', 'en_directorio', v_privilegio) THEN
      RAISE EXCEPTION 'VERIFY: anon puede % en community_members.en_directorio', v_privilegio;
    END IF;
  END LOOP;
  FOREACH v_privilegio IN ARRAY ARRAY['INSERT', 'UPDATE'] LOOP
    IF has_column_privilege('authenticated', 'public.community_members', 'en_directorio', v_privilegio) THEN
      RAISE EXCEPTION 'VERIFY: authenticated puede % en community_members.en_directorio: solo se cambia por RPC',
        v_privilegio;
    END IF;
  END LOOP;
  IF NOT (SELECT c.relrowsecurity FROM pg_catalog.pg_class c
           WHERE c.oid = 'public.community_members'::regclass) THEN
    RAISE EXCEPTION 'VERIFY: public.community_members no tiene RLS';
  END IF;
  IF has_table_privilege('anon', 'public.community_members', 'SELECT') THEN
    RAISE EXCEPTION 'VERIFY: anon lee public.community_members';
  END IF;

  -- Las funciones.
  FOR v_firma, v_quien, v_definer IN
    SELECT f.firma, f.quien, f.definer
      FROM (VALUES
        ('public.comunidad_salida_apaga_directorio()',                   'nadie',         true),
        ('public.aparecer_en_directorio_comunidad(uuid, boolean)',       'authenticated', true),
        ('public.comunidad_exige_directorio(uuid)',                      'nadie',         true),
        ('public.estado_directorio_comunidad(uuid)',                     'authenticated', true),
        ('public.comercios_de_comunidad(uuid, text, uuid, integer)',     'authenticated', true),
        ('public.productos_de_comercios(uuid[], integer)',               'authenticated', false)
      ) AS f(firma, quien, definer)
  LOOP
    v_proc := to_regprocedure(v_firma);
    IF v_proc IS NULL THEN
      RAISE EXCEPTION 'VERIFY: falta la funcion %', v_firma;
    END IF;
    IF EXISTS (SELECT 1
                 FROM pg_catalog.pg_proc p,
                      LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                WHERE p.oid = v_proc AND a.grantee = 0) THEN
      RAISE EXCEPTION 'VERIFY: PUBLIC ejecuta %', v_firma;
    END IF;
    IF has_function_privilege('anon', v_proc, 'EXECUTE') THEN
      RAISE EXCEPTION 'VERIFY: anon ejecuta %', v_firma;
    END IF;
    IF v_quien = 'authenticated' AND NOT has_function_privilege('authenticated', v_proc, 'EXECUTE') THEN
      RAISE EXCEPTION 'VERIFY: authenticated no ejecuta %', v_firma;
    END IF;
    IF v_quien <> 'authenticated' AND has_function_privilege('authenticated', v_proc, 'EXECUTE') THEN
      RAISE EXCEPTION 'VERIFY: authenticated ejecuta %', v_firma;
    END IF;
    IF (SELECT p.prosecdef FROM pg_catalog.pg_proc p WHERE p.oid = v_proc) IS DISTINCT FROM v_definer THEN
      RAISE EXCEPTION 'VERIFY: % tiene que ser SECURITY %', v_firma,
        CASE WHEN v_definer THEN 'DEFINER' ELSE 'INVOKER' END;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                    WHERE p.oid = v_proc
                      AND p.proconfig && ARRAY['search_path=""', 'search_path=public']) THEN
      RAISE EXCEPTION 'VERIFY: % no tiene search_path fijo', v_firma;
    END IF;
  END LOOP;

  -- El trigger. tgtype: 1 por fila + 2 BEFORE + 16 UPDATE = 19.
  SELECT tg.tgfoid, tg.tgtype, tg.tgenabled INTO v_trg
    FROM pg_catalog.pg_trigger tg
   WHERE tg.tgrelid = 'public.community_members'::regclass
     AND tg.tgname = 'directorio_se_apaga_al_salir'
     AND NOT tg.tgisinternal;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'VERIFY: falta el trigger directorio_se_apaga_al_salir en public.community_members';
  END IF;
  IF v_trg.tgenabled NOT IN ('O', 'A') THEN
    RAISE EXCEPTION 'VERIFY: el trigger directorio_se_apaga_al_salir esta apagado';
  END IF;
  IF v_trg.tgfoid IS DISTINCT FROM to_regprocedure('public.comunidad_salida_apaga_directorio()') THEN
    RAISE EXCEPTION 'VERIFY: el trigger directorio_se_apaga_al_salir no llama a comunidad_salida_apaga_directorio()';
  END IF;
  IF v_trg.tgtype <> 19 THEN
    RAISE EXCEPTION 'VERIFY: el trigger directorio_se_apaga_al_salir no es BEFORE UPDATE por fila: tgtype %',
      v_trg.tgtype;
  END IF;
END
$verify$;

NOTIFY pgrst, 'reload schema';
