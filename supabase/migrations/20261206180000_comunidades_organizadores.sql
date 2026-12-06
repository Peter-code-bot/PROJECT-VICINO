-- Comunidades para organizadores (fase 1): enlaces de invitacion, eventos con
-- asistencia, publicaciones fijadas, organizador verificado, y sacar y vetar
-- miembros.
--
-- Change de OpenSpec: openspec/changes/2026-12-06-comunidades-organizadores/
-- (design.md D1 a D13 y specs/communities/spec.md).
--
-- ---------------------------------------------------------------------------
-- COMO SE APLICA
--
-- Una sola migracion y una sola transaccion: scripts/apply-migration.mjs
-- envuelve el archivo entero junto con su fila del ledger, asi que aqui no hay
-- BEGIN ni COMMIT. Es idempotente de punta a punta (if not exists, create or
-- replace, drop trigger if exists antes de crear): aplicarla dos veces no
-- falla. Reversion:
-- docs/rollback/20261206180000_comunidades_organizadores_rollback.sql.
--
-- El archivo va por secciones, en este orden:
--   0. Cabecera: lock_timeout y preflight.
--   1. Tablas, columnas de organizador, topes y veto en la base.
--   Despues: invitaciones, eventos, fijadas, organizador y miembros, y al
--   final la verificacion (DO $verify$).
--
-- ---------------------------------------------------------------------------
-- LA IDEA DE SEGURIDAD
--
-- anon sigue en cero: ninguna tabla ni RPC nueva le da nada. Las seis tablas
-- nuevas llevan RLS, ninguna policy y ningun privilegio para anon ni para
-- authenticated: se leen y se escriben solo por RPC SECURITY DEFINER con
-- search_path fijo. Supabase da por omision todo privilegio sobre una tabla o
-- funcion nueva de public a anon y authenticated; por eso cada objeto nuevo
-- lleva su REVOKE aqui mismo, tambien FROM PUBLIC.
--
-- Las tres columnas nuevas de communities no se conceden. Esa tabla tiene
-- grants POR COLUMNA (20260912200000, seccion 6.1), asi que una columna nueva
-- nace sin lectura de cliente y se lee por RPC.
--
-- El veto (community_bans) lo garantiza la base y no cada RPC: dos triggers
-- BEFORE rechazan que la fila de una persona vetada quede activa en
-- community_members o que su solicitud quede pendiente o aceptada. Asi las
-- cuatro puertas de entrada (alternar_membresia_comunidad,
-- solicitar_union_comunidad, resolver_solicitud_union y la de los enlaces)
-- quedan cubiertas sin reescribir el cuerpo de las tres que ya existen, y
-- tambien cualquier puerta futura.
--
-- ORDEN DE LLAVES Y FILAS, para no cruzar bloqueos (40P01):
--   Enlaces: comunidad:membresia:<usuario> -> la fila del enlace (FOR UPDATE)
--   -> comunidad:mando:<comunidad>.
--   Eventos: comunidad:membresia:<usuario> -> comunidad:mando:<comunidad> (si
--   la RPC la toma) -> filas de evento (FOR UPDATE) -> solo entonces lo que
--   bloquea la fila de communities (alta o baja de miembro; alta, baja u
--   ocultar una publicacion). Ninguna RPC nueva toma la llave de mando despues
--   de bloquear una fila de evento.
-- Por que el evento va antes que communities: borrar una publicacion ya bloquea
-- el evento primero (la FK de su hilo corre antes que publicacion_cuenta), y
-- salir toma la llave de mando primero y suelta asistencias antes de contar
-- miembros (seccion 1.13).
-- Residuos conocidos, no se arreglan aqui (40P01 raro, se reintenta):
-- delete_user_data no toma llaves y borra publicaciones antes que membresias,
-- asi que rara vez se cruza con una salida simultanea. Y cuando sale la duena,
-- alternar llama a comunidad_traspasa_mando, que escribe communities ANTES de
-- soltar sus asistencias: se puede cruzar con quien borre el hilo de un evento
-- al que ella va, o con una RPC de evento que no tome la llave de mando.
-- ---------------------------------------------------------------------------

-- Ningun ALTER se queda esperando un candado: si no lo consigue en 5 s, la
-- migracion entera aborta en vez de hacer fila delante del trafico.
SET LOCAL lock_timeout = '5s';

-- ===========================================================================
-- 0. PREFLIGHT: las funciones de comunidades que esta migracion usa (las
--    llama, o sus triggers cubren su comportamiento) tienen que existir con
--    la firma exacta. Si falta alguna, la migracion no toca nada.
--    Quien agregue una seccion que use otra funcion existente la suma aqui.
-- ===========================================================================
DO $preflight$
DECLARE
  v_faltan text[];
BEGIN
  SELECT array_agg(f ORDER BY f) INTO v_faltan
    FROM unnest(ARRAY[
      'public.comunidades_limite(text)',
      'public.es_miembro_de_comunidad(uuid)',
      'public.es_moderador_de_comunidad(uuid)',
      'public.hay_bloqueo_con(uuid)',
      'public.comunidad_bloqueo_con_mando(uuid, uuid)',
      'public.solicitud_aceptada_vigente(uuid, uuid)',
      'public.puedo_ver_publicacion(uuid)',
      'public.community_post_imagenes_validas(text[], uuid, uuid)',
      'public.profile_public_name(text, boolean, text, text)',
      'public.has_role(uuid, public.app_role)',
      'vicino_guard.cuenta_suspendida()',
      'public.comunidad_notifica(uuid, text, text, text, jsonb)',
      'public.alternar_membresia_comunidad(uuid)',
      'public.solicitar_union_comunidad(uuid, text)',
      'public.resolver_solicitud_union(uuid, boolean)',
      'public.delete_user_data(uuid)'
    ]) AS f
   WHERE to_regprocedure(f) IS NULL;

  IF v_faltan IS NOT NULL THEN
    RAISE EXCEPTION 'PREFLIGHT: faltan funciones de comunidades: %',
      array_to_string(v_faltan, ', ')
      USING ERRCODE = '42883';
  END IF;
END
$preflight$;


-- ===========================================================================
-- 1. TABLAS, COLUMNAS DE ORGANIZADOR, TOPES Y VETO EN LA BASE
--
-- Las seis tablas de D1. Todas: RLS activa, ninguna policy y REVOKE ALL de
-- public, anon y authenticated. service_role conserva lo que Supabase le da
-- por omision (la vista previa de un enlace se lee desde el servidor).
--
-- Las claves foraneas hacia profiles son CASCADE cuando la fila es de esa
-- persona (su canje, su asistencia, su veto) y SET NULL cuando solo dice quien
-- hizo algo (quien creo el enlace o el evento, quien veto, quien fijo, quien
-- verifico). Asi delete_user_data, que al final borra profiles, no falla y no
-- se lleva lo que es de la comunidad (D10).
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- 1.1 community_invites: enlaces de invitacion (D2).
--
-- El token va en claro: ningun cliente lee esta tabla y solo el mando lo
-- recupera por RPC (un QR impreso vive meses y hay que poder volver a
-- copiarlo). Son 64 caracteres hex: dos gen_random_uuid() sin guiones, 244
-- bits de azar. max_usos NULL = sin tope.
-- ---------------------------------------------------------------------------
create table if not exists public.community_invites (
  id            uuid primary key default gen_random_uuid(),
  community_id  uuid not null references public.communities(id) on delete cascade,
  token         text not null,
  creada_por    uuid references public.profiles(id) on delete set null,
  created_at    timestamptz not null default now(),
  expira_at     timestamptz not null,
  max_usos      integer,
  usos          integer not null default 0,
  entra_directo boolean not null default true,
  revocada_at   timestamptz,
  constraint community_invites_token_key unique (token),
  constraint community_invites_token_formato check (token ~ '^[0-9a-f]{64}$'),
  constraint community_invites_max_usos_rango check (max_usos is null or max_usos between 1 and 5000),
  constraint community_invites_usos_validos check (usos >= 0 and (max_usos is null or usos <= max_usos))
);

create index if not exists idx_community_invites_comunidad
  on public.community_invites (community_id, created_at desc);

alter table public.community_invites enable row level security;
revoke all on public.community_invites from public, anon, authenticated;

comment on table public.community_invites is
  'Enlaces de invitacion a una comunidad (D2). Sin grants ni policies: los crea, lista y revoca el mando por RPC, y se canjean con canjear_invitacion_comunidad. El token va en claro porque solo el mando lo recupera por RPC.';
comment on column public.community_invites.entra_directo is
  'Solo cuenta en una comunidad privada: true = canjear deja entrar (pase por adelantado del mando); false = canjear crea una solicitud normal. En una publica siempre se entra.';

-- ---------------------------------------------------------------------------
-- 1.2 community_invite_redemptions: quien canjeo que enlace. Un uso por
-- persona y enlace (la PK), aunque canjee dos veces.
-- ---------------------------------------------------------------------------
create table if not exists public.community_invite_redemptions (
  invite_id  uuid not null references public.community_invites(id) on delete cascade,
  user_id    uuid not null references public.profiles(id) on delete cascade,
  resultado  text not null,
  created_at timestamptz not null default now(),
  constraint community_invite_redemptions_pkey primary key (invite_id, user_id),
  constraint community_invite_redemptions_resultado_valido check (resultado in ('miembro', 'solicitud'))
);

create index if not exists idx_community_invite_redemptions_user
  on public.community_invite_redemptions (user_id);

alter table public.community_invite_redemptions enable row level security;
revoke all on public.community_invite_redemptions from public, anon, authenticated;

comment on table public.community_invite_redemptions is
  'Canjes de enlaces de invitacion: una fila por persona y enlace, con el resultado (miembro o solicitud). Sostiene el conteo de usos y las altas por enlace de los numeros del mando. Sin grants ni policies.';

-- ---------------------------------------------------------------------------
-- 1.3 community_events: eventos de una comunidad (D3).
--
-- El evento es de la comunidad, no de quien lo creo: creado_por es SET NULL.
-- post_id es el hilo del evento en el muro. La foranea compuesta (post_id,
-- community_id) impide que el hilo sea de otra comunidad, y su ON DELETE SET
-- NULL (post_id) solo vacia post_id: si se borra la publicacion el evento NO
-- se cancela, se queda sin hilo (D3). Con MATCH SIMPLE, un post_id NULL no se
-- comprueba.
--
-- Sin hora de fin, un evento termina 4 h despues de empezar: eso lo decide
-- comunidad_evento_fin (1.9), no una columna. Los CHECK son el respaldo de las
-- validaciones de las RPC, que dan los mensajes; ninguno mira now() (un CHECK
-- no puede depender de la hora: el evento pasa, la fila sigue siendo valida).
-- ---------------------------------------------------------------------------
create table if not exists public.community_events (
  id                     uuid primary key default gen_random_uuid(),
  community_id           uuid not null references public.communities(id) on delete cascade,
  creado_por             uuid references public.profiles(id) on delete set null,
  post_id                uuid,
  titulo                 text not null,
  descripcion            text not null default '',
  inicia_at              timestamptz not null,
  termina_at             timestamptz,
  lugar_nombre           text not null,
  lugar_direccion        text,
  lugar_lat              double precision,
  lugar_lng              double precision,
  foto_path              text,
  cupo                   integer,
  asistentes_count       integer not null default 0,
  cancelado_at           timestamptz,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  ultimo_aviso_cambio_at timestamptz,
  constraint community_events_post_fkey foreign key (post_id, community_id)
    references public.community_posts (id, community_id) on delete set null (post_id),
  constraint community_events_titulo_largo check (char_length(btrim(titulo)) between 3 and 120),
  constraint community_events_descripcion_larga check (char_length(descripcion) <= 2000),
  constraint community_events_fin_valido check (
    termina_at is null
    or (termina_at > inicia_at and termina_at <= inicia_at + interval '14 days')
  ),
  constraint community_events_lugar_largo check (char_length(btrim(lugar_nombre)) between 3 and 120),
  constraint community_events_direccion_larga check (
    lugar_direccion is null or char_length(lugar_direccion) <= 200
  ),
  -- Los dos o ninguno. Escrito sin un NULL suelto en ninguna rama: un CHECK
  -- que evalua a NULL PASA, y "lat between -90 and 90 and lng between ..." con
  -- lng NULL daria NULL y dejaria entrar una latitud sin longitud. BETWEEN
  -- tambien rechaza NaN e infinito.
  constraint community_events_coordenadas_validas check (
    (lugar_lat is null and lugar_lng is null)
    or (lugar_lat is not null and lugar_lng is not null
        and lugar_lat between -90 and 90
        and lugar_lng between -180 and 180)
  ),
  constraint community_events_cupo_rango check (cupo is null or cupo between 1 and 100000),
  constraint community_events_asistentes_no_negativos check (asistentes_count >= 0),
  constraint community_events_foto_path_largo check (foto_path is null or char_length(foto_path) <= 512)
);

create index if not exists idx_community_events_proximos
  on public.community_events (community_id, inicia_at)
  where cancelado_at is null;
create index if not exists idx_community_events_creados
  on public.community_events (community_id, created_at desc);
-- Un hilo es de un solo evento.
create unique index if not exists uq_community_events_post
  on public.community_events (post_id)
  where post_id is not null;

alter table public.community_events enable row level security;
revoke all on public.community_events from public, anon, authenticated;

comment on table public.community_events is
  'Eventos de una comunidad (D3). Los crea, edita y cancela el mando por RPC; los ve quien puede ver la comunidad. Es de la comunidad, no de quien lo creo (creado_por SET NULL). post_id es su hilo en el muro: si se borra la publicacion, post_id queda NULL y el evento sigue. Sin grants ni policies.';
comment on column public.community_events.termina_at is
  'NULL = termina 4 h despues de inicia_at (comunidad_evento_fin). Si va, es posterior al inicio y a lo mas 14 dias despues.';
comment on column public.community_events.asistentes_count is
  'Denormalizado: lo mantiene el trigger evento_cuenta_asistentes con cada fila de community_event_rsvps que entra o sale, y nunca baja de 0.';
comment on column public.community_events.ultimo_aviso_cambio_at is
  'Ultimo aviso "cambio" a quienes asisten. Acota esos avisos a uno por aviso_cambio_minutos (comunidades_limite).';

-- ---------------------------------------------------------------------------
-- 1.4 community_event_rsvps: quien marco "Asistire". El contador del evento
-- lo lleva un trigger (1.12).
-- ---------------------------------------------------------------------------
create table if not exists public.community_event_rsvps (
  event_id   uuid not null references public.community_events(id) on delete cascade,
  user_id    uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  constraint community_event_rsvps_pkey primary key (event_id, user_id)
);

create index if not exists idx_community_event_rsvps_user
  on public.community_event_rsvps (user_id);

alter table public.community_event_rsvps enable row level security;
revoke all on public.community_event_rsvps from public, anon, authenticated;

comment on table public.community_event_rsvps is
  'Asistencias a eventos. Cada fila que entra o sale mueve community_events.asistentes_count (trigger evento_cuenta_asistentes). Salir de la comunidad borra las de sus eventos que no han terminado (trigger asistencias_sueltas_al_salir). Los nombres solo los ve el mando, por RPC. Sin grants ni policies.';

-- ---------------------------------------------------------------------------
-- 1.5 community_bans: el veto de una comunidad (D6).
--
-- NO ES autor_vetado_para_mi. Esa funcion (20260912200000) habla de cuenta
-- suspendida o de bloqueo entre dos personas. Este veto es otra cosa: el mando
-- saco a alguien de SU comunidad y no lo deja volver a entrar.
-- ---------------------------------------------------------------------------
create table if not exists public.community_bans (
  community_id uuid not null references public.communities(id) on delete cascade,
  user_id      uuid not null references public.profiles(id) on delete cascade,
  vetado_por   uuid references public.profiles(id) on delete set null,
  created_at   timestamptz not null default now(),
  constraint community_bans_pkey primary key (community_id, user_id)
);

alter table public.community_bans enable row level security;
revoke all on public.community_bans from public, anon, authenticated;

comment on table public.community_bans is
  'Veto de una comunidad (D6): esa persona no vuelve a entrar ni a pedir entrar. Lo garantizan los triggers comunidad_veto_membresia y comunidad_veto_solicitud, no cada RPC. NO confundir con autor_vetado_para_mi, que es cuenta suspendida o bloqueo entre personas. Sin grants ni policies.';

-- ---------------------------------------------------------------------------
-- 1.6 community_post_pins: publicaciones fijadas (D4).
--
-- Tabla aparte y no columnas en community_posts: esa tabla tiene GRANT SELECT
-- de TABLA a authenticated (20260912200000, seccion 6.3), asi que una columna
-- nueva ahi se leeria por REST y fijada_por delataria quien manda. La foranea
-- compuesta ata la fijada a la comunidad de su publicacion; al borrar la
-- publicacion, la fijada se va con ella.
-- ---------------------------------------------------------------------------
create table if not exists public.community_post_pins (
  post_id      uuid not null,
  community_id uuid not null references public.communities(id) on delete cascade,
  fijada_por   uuid references public.profiles(id) on delete set null,
  created_at   timestamptz not null default now(),
  constraint community_post_pins_pkey primary key (post_id),
  constraint community_post_pins_post_fkey foreign key (post_id, community_id)
    references public.community_posts (id, community_id) on delete cascade
);

create index if not exists idx_community_post_pins_comunidad
  on public.community_post_pins (community_id);

alter table public.community_post_pins enable row level security;
revoke all on public.community_post_pins from public, anon, authenticated;

comment on table public.community_post_pins is
  'Publicaciones fijadas de una comunidad (D4), hasta comunidades_limite(''fijadas''). Tabla aparte porque community_posts se lee por REST y fijada_por diria quien manda; las fijadas se leen por RPC, que nunca dice quien fijo. Sin grants ni policies.';

-- ---------------------------------------------------------------------------
-- 1.7 communities: organizador verificado (D5).
--
-- Sin GRANT, a proposito: communities tiene grants por columna, asi que estas
-- tres nacen sin lectura de cliente. Se leen por RPC con la regla de D5 (la
-- insignia vale mientras organizador_id = owner_id y su perfil no este
-- oculto). SET NULL en las dos foraneas: borrar la cuenta del organizador o
-- del admin que verifico no borra la comunidad.
-- ---------------------------------------------------------------------------
alter table public.communities
  add column if not exists organizador_id uuid references public.profiles(id) on delete set null;
alter table public.communities
  add column if not exists organizador_verificado_at timestamptz;
alter table public.communities
  add column if not exists organizador_verificado_por uuid references public.profiles(id) on delete set null;

comment on column public.communities.organizador_id is
  'Organizador verificado: el dueno al momento de verificar. La insignia vale mientras organizador_id = owner_id y su perfil no este oculto. NO concedida a ningun rol: se lee por RPC.';
comment on column public.communities.organizador_verificado_at is
  'Cuando un admin de VICINO verifico al organizador. NO concedida a ningun rol.';
comment on column public.communities.organizador_verificado_por is
  'Admin de VICINO que verifico. NO concedida a ningun rol.';

-- ---------------------------------------------------------------------------
-- 1.8 Topes: comunidades_limite conserva sus 20 claves y valores, y suma las
-- seis de D9. Misma firma, immutable, search_path vacio; solo authenticated
-- la ejecuta.
-- ---------------------------------------------------------------------------
create or replace function public.comunidades_limite(p_clave text)
returns integer
language plpgsql
immutable
set search_path to ''
as $function$
DECLARE v INT;
BEGIN
  v := CASE p_clave
         WHEN 'comunidades_fundadas_vivas' THEN 3
         -- YA NO SE APLICA (20260916140000): fundar no tiene ventana de 24 h.
         -- La clave sobrevive para que una llamada olvidada devuelva un numero
         -- en vez de un 22023.
         WHEN 'comunidades_fundadas_24h'   THEN 1
         WHEN 'separacion_propias_metros'  THEN 1000
         WHEN 'membresias_vivas'           THEN 20
         WHEN 'membresias_altas_24h'       THEN 10
         WHEN 'publicaciones_24h'          THEN 10
         WHEN 'comentarios_24h'            THEN 60
         WHEN 'reacciones_24h'             THEN 300
         WHEN 'descripciones_24h'          THEN 10
         WHEN 'pagina_muro'                THEN 30
         WHEN 'pagina_descubrir'           THEN 30
         WHEN 'radio_descubrir_metros'     THEN 5000
         -- Archivo 4:
         WHEN 'solicitudes_union_24h'      THEN 10
         WHEN 'moderadores_por_comunidad'  THEN 5
         -- YA NO SE APLICAN (20260916140000): mover el centro es ilimitado en
         -- veces y en distancia. Mismo motivo que arriba para no borrarlas.
         WHEN 'centros_24h'                THEN 2
         WHEN 'centro_radio_metros'        THEN 1000
         WHEN 'pagina_solicitudes'         THEN 30
         -- Archivo 5:
         WHEN 'moderadores_24h'            THEN 10
         -- Archivo 6:
         WHEN 'imagenes_por_publicacion'   THEN 4
         WHEN 'ruta_imagen_caracteres'     THEN 512
         -- Organizadores (20261206180000):
         WHEN 'invitaciones_vigentes'      THEN 10
         WHEN 'invitaciones_24h'           THEN 20
         WHEN 'eventos_24h'                THEN 5
         WHEN 'eventos_proximos'           THEN 30
         WHEN 'fijadas'                    THEN 3
         WHEN 'aviso_cambio_minutos'       THEN 60
         ELSE NULL
       END;
  IF v IS NULL THEN
    RAISE EXCEPTION 'limite desconocido: %', p_clave USING ERRCODE = '22023';
  END IF;
  RETURN v;
END;
$function$;

comment on function public.comunidades_limite(text) is
  'Tabla de cuotas del producto, en un solo sitio. membresias_vivas x pagina_muro = 600 es la cota dura del fan-out del muro unificado. Desde 20260912240000 incluye moderadores_24h; desde 20260916140000, imagenes_por_publicacion (4) y ruta_imagen_caracteres (512); desde 20261206180000, los topes de organizadores: invitaciones_vigentes (10) e invitaciones_24h (20) por comunidad, eventos_24h (5) y eventos_proximos (30) por comunidad, fijadas (3) por comunidad y aviso_cambio_minutos (60) por evento. DOS CLAVES SIGUEN AQUI SIN APLICARSE, a proposito: comunidades_fundadas_24h y centros_24h (mas centro_radio_metros) se conservan para que una llamada olvidada devuelva un numero en vez de un 22023, pero fundar ya no tiene ventana de 24 h y mover el centro no tiene limite de veces ni de distancia. Una clave desconocida lanza 22023 a proposito.';

revoke all on function public.comunidades_limite(text) from public, anon, authenticated;
grant execute on function public.comunidades_limite(text) to authenticated;

-- ---------------------------------------------------------------------------
-- 1.9 Cuando termina un evento. Sin hora de fin, 4 h despues de empezar: eso
-- decide "ya paso", el cierre de la asistencia y el fin en el calendario.
-- STABLE y no IMMUTABLE porque timestamptz + interval es STABLE (depende de la
-- zona de la sesion). No se concede: la usan triggers y RPC DEFINER.
-- ---------------------------------------------------------------------------
create or replace function public.comunidad_evento_fin(p_inicia timestamptz, p_termina timestamptz)
returns timestamptz
language sql
stable
set search_path to ''
as $function$
  select coalesce(p_termina, p_inicia + interval '4 hours');
$function$;

comment on function public.comunidad_evento_fin(timestamptz, timestamptz) is
  'Fin de un evento: termina_at, o inicia_at + 4 h si no tiene. Un evento termino cuando esto es anterior a now(). No concedida a nadie: la usan triggers y RPC DEFINER.';

revoke all on function public.comunidad_evento_fin(timestamptz, timestamptz) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 1.10 El veto en community_members: la fila de una persona vetada no puede
-- quedar activa. Cubre el INSERT con left_at nulo y el UPDATE que pasa
-- left_at de algo a nulo, que es lo que hace el ON CONFLICT de
-- alternar_membresia_comunidad y de resolver_solicitud_union (en un INSERT ...
-- ON CONFLICT DO UPDATE el trigger BEFORE INSERT corre siempre, antes de
-- saber si hay conflicto). Un UPDATE que no reactiva la fila (cambiar el rol,
-- salir) no lo dispara: el veto no encierra a nadie. Ojo: un INSERT ... ON
-- CONFLICT de una persona vetada falla aunque su fila ya estuviera activa,
-- por lo mismo; la expulsion deja salida y veto en la misma transaccion, asi
-- que no quedan vetados activos.
--
-- Mismo mensaje y codigo que el bloqueo con quien manda, a proposito: el
-- texto no confirma si es veto o bloqueo.
-- ---------------------------------------------------------------------------
create or replace function public.comunidad_veto_bloquea_membresia()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
BEGIN
  -- Una fila que sale o que ya salio no abre ninguna puerta.
  IF NEW.left_at IS NOT NULL THEN
    RETURN NEW;
  END IF;
  -- Un UPDATE de una fila que ya estaba activa no es entrar.
  IF TG_OP = 'UPDATE' AND OLD.left_at IS NULL THEN
    RETURN NEW;
  END IF;

  IF EXISTS (SELECT 1
               FROM public.community_bans b
              WHERE b.community_id = NEW.community_id
                AND b.user_id      = NEW.user_id) THEN
    RAISE EXCEPTION 'No puedes unirte a esa comunidad.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;

comment on function public.comunidad_veto_bloquea_membresia() is
  'BEFORE INSERT OR UPDATE OF left_at en community_members (trigger comunidad_veto_membresia). Rechaza con 42501 "No puedes unirte a esa comunidad." que la fila de una persona con veto en community_bans quede activa (INSERT con left_at nulo, o UPDATE que lo pasa de algo a nulo). Cubre todas las puertas de entrada, presentes y futuras. No concedida a nadie.';

revoke all on function public.comunidad_veto_bloquea_membresia() from public, anon, authenticated;

drop trigger if exists comunidad_veto_membresia on public.community_members;
create trigger comunidad_veto_membresia
  before insert or update of left_at on public.community_members
  for each row execute function public.comunidad_veto_bloquea_membresia();

-- ---------------------------------------------------------------------------
-- 1.11 El veto en community_join_requests: la solicitud de una persona vetada
-- no puede quedar pendiente ni aceptada, ni al insertarla ni al cambiarle el
-- estado. La rechazada que deja una expulsion (y la cancelada) si pasan: son
-- las que cierran la puerta, y la rechazada es la que revoca el pase de una
-- privada (solicitud_aceptada_vigente mira la ultima resuelta).
-- ---------------------------------------------------------------------------
create or replace function public.comunidad_veto_bloquea_solicitud()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
BEGIN
  IF NEW.status NOT IN ('pendiente', 'aceptada') THEN
    RETURN NEW;
  END IF;
  -- Un UPDATE que no cambia el estado no abre nada.
  IF TG_OP = 'UPDATE' AND OLD.status IS NOT DISTINCT FROM NEW.status THEN
    RETURN NEW;
  END IF;

  IF EXISTS (SELECT 1
               FROM public.community_bans b
              WHERE b.community_id = NEW.community_id
                AND b.user_id      = NEW.user_id) THEN
    RAISE EXCEPTION 'No puedes unirte a esa comunidad.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;

comment on function public.comunidad_veto_bloquea_solicitud() is
  'BEFORE INSERT OR UPDATE OF status en community_join_requests (trigger comunidad_veto_solicitud). Rechaza con 42501 "No puedes unirte a esa comunidad." que la solicitud de una persona con veto quede pendiente o aceptada, al insertarla o al cambiarle el estado. La rechazada y la cancelada pasan. No concedida a nadie.';

revoke all on function public.comunidad_veto_bloquea_solicitud() from public, anon, authenticated;

drop trigger if exists comunidad_veto_solicitud on public.community_join_requests;
create trigger comunidad_veto_solicitud
  before insert or update of status on public.community_join_requests
  for each row execute function public.comunidad_veto_bloquea_solicitud();

-- ---------------------------------------------------------------------------
-- 1.12 asistentes_count sigue a las filas de community_event_rsvps: +1 por
-- cada una que entra y -1 por cada una que sale (por RPC, por salir de la
-- comunidad o en cascada al borrar una cuenta), sin bajar nunca de 0.
--
-- Si el evento ya no esta (se borra en cascada con su comunidad), el UPDATE no
-- encuentra la fila y no hace nada.
-- ---------------------------------------------------------------------------
create or replace function public.comunidad_evento_cuenta_asistentes()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    UPDATE public.community_events
       SET asistentes_count = asistentes_count + 1
     WHERE id = NEW.event_id;
    RETURN NEW;
  END IF;

  UPDATE public.community_events
     SET asistentes_count = GREATEST(asistentes_count - 1, 0)
   WHERE id = OLD.event_id;
  RETURN OLD;
END;
$function$;

comment on function public.comunidad_evento_cuenta_asistentes() is
  'AFTER INSERT OR DELETE en community_event_rsvps (trigger evento_cuenta_asistentes). Mantiene community_events.asistentes_count: +1 al entrar una asistencia, -1 al salir, nunca bajo 0. No concedida a nadie.';

revoke all on function public.comunidad_evento_cuenta_asistentes() from public, anon, authenticated;

drop trigger if exists evento_cuenta_asistentes on public.community_event_rsvps;
create trigger evento_cuenta_asistentes
  after insert or delete on public.community_event_rsvps
  for each row execute function public.comunidad_evento_cuenta_asistentes();

-- ---------------------------------------------------------------------------
-- 1.13 Salir de la comunidad, por la puerta que sea (alternar, una expulsion o
-- cualquier UPDATE que ponga left_at), suelta las asistencias de esa persona a
-- los eventos de ESA comunidad que no han terminado. Las de eventos que ya
-- terminaron se quedan: son historia y cuentan en los numeros del mando. El
-- borrado de cada asistencia baja su contador por el trigger de 1.12.
--
-- ORDEN DE CANDADOS. El trigger se llama asistencias_sueltas_al_salir para que
-- corra ANTES que comunidad_cuenta_miembros: los AFTER de un mismo evento
-- corren por orden de nombre (en bytes), y 'a' va antes que 'c'. Asi quien
-- sale o saca (llave de membresia, llave de mando, fila del miembro) bloquea
-- primero las filas de evento (el contador de asistentes) y despues la de
-- communities (el contador de miembros), el orden de la cabecera (la salida de
-- la duena es la excepcion: ver los residuos de la cabecera). Corriendo
-- despues, una salida tenia communities y esperaba un evento mientras
-- editar_evento_comunidad tenia el evento y esperaba communities (40P01).
-- La prueba "salir suelta las asistencias antes de contar miembros" fija el
-- orden en pg_trigger. Ojo: una salida de varias filas en una sola sentencia
-- intercala por fila (cuenta la primera antes de soltar la segunda); todas
-- las salidas de hoy son de una fila.
-- ---------------------------------------------------------------------------
create or replace function public.comunidad_salida_borra_asistencias()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
BEGIN
  DELETE FROM public.community_event_rsvps r
   USING public.community_events e
   WHERE r.event_id     = e.id
     AND r.user_id      = NEW.user_id
     AND e.community_id = NEW.community_id
     AND public.comunidad_evento_fin(e.inicia_at, e.termina_at) >= now();
  RETURN NEW;
END;
$function$;

comment on function public.comunidad_salida_borra_asistencias() is
  'AFTER UPDATE OF left_at en community_members cuando la fila pasa de activa a salida (trigger asistencias_sueltas_al_salir, que corre antes que comunidad_cuenta_miembros por orden de nombre: filas de evento antes que la de communities). Borra las asistencias de esa persona a eventos de esa comunidad que no han terminado (comunidad_evento_fin >= now()); el contador baja por evento_cuenta_asistentes. No concedida a nadie.';

revoke all on function public.comunidad_salida_borra_asistencias() from public, anon, authenticated;

-- El nombre anterior (membresia_suelta_asistencias) corria despues de
-- comunidad_cuenta_miembros; se quita si quedo de una version previa.
drop trigger if exists membresia_suelta_asistencias on public.community_members;
drop trigger if exists asistencias_sueltas_al_salir on public.community_members;
create trigger asistencias_sueltas_al_salir
  after update of left_at on public.community_members
  for each row
  when (OLD.left_at IS NULL AND NEW.left_at IS NOT NULL)
  execute function public.comunidad_salida_borra_asistencias();
