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
-- docs/rollback/20261207100000_comunidades_organizadores_rollback.sql.
--
-- El archivo va por secciones, en este orden:
--   0. Cabecera: lock_timeout y preflight.
--   1. Tablas, columnas de organizador, topes y veto en la base.
--   2. Invitaciones: crear, revocar, listar y canjear enlaces, y su vista
--      previa.
--   3. Eventos: crear, ver, asistir, editar y cancelar, y los avisos
--      "nuevo", "cambio" y "cancelado".
--   4. Fijadas: fijar y quitar publicaciones del muro, y leerlas.
--   5. Organizador: verificar al organizador y leer su identidad, y la
--      busqueda del panel de admin.
--   6. Miembros: sacar y vetar, quitar el veto, la lista de vetados y los
--      numeros del mando.
--   7. Borrado de cuenta: delete_user_data toma lo que va a tocar, en el
--      orden de abajo, antes de escribir communities.
--   Al final: una sola firma por funcion (DO $sin_sobrecargas$), la
--   verificacion (DO $verify$) y el aviso a PostgREST (NOTIFY).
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
--   -> comunidad:mando:<comunidad>. Crear un enlace (seccion 2) toma
--   comunidad:membresia:<quien crea> y despues comunidad:invitar:<comunidad>
--   (solo crear toma esa llave), y revisa el mando con las dos tomadas: hace
--   fila con sacar a esa persona (seccion 6), que toma la misma llave de
--   membresia antes de buscar sus enlaces. Si crear toma esa llave primero,
--   sacar ve el enlace nuevo y lo revoca; si la toma despues, ya no encuentra
--   el mando (42501). Su INSERT es una fila nueva: no bloquea enlaces que ya
--   existan.
--   Eventos: comunidad:membresia:<usuario> -> comunidad:mando:<comunidad> (si
--   la RPC la toma) -> la fila de la publicacion del hilo (si se escribe) ->
--   filas de evento (FOR UPDATE) -> solo entonces lo que bloquea la fila de
--   communities (alta o baja de miembro; alta, baja u ocultar una
--   publicacion). Ninguna RPC nueva toma la llave de mando despues de bloquear
--   una fila de evento.
--   Crear un evento (seccion 3) toma solo comunidad:eventos:<comunidad>, antes
--   de escribir nada, y despues escribe su hilo, una publicacion nueva
--   (publicacion_cuenta bloquea communities), y al final el evento, una fila
--   nueva: no bloquea ninguna fila de evento que ya exista. Ninguna RPC pide
--   esa llave teniendo ya la fila de communities o una fila de evento. Asistir
--   toma comunidad:membresia:<usuario> y despues la fila del evento (FOR
--   UPDATE), como salir; la asistencia que entra o sale solo escribe esa fila.
--   Editar y cancelar un evento (seccion 3) toman comunidad:mando:<comunidad>
--   antes de la fila del evento, siempre: la salida de la duena escribe
--   communities antes de soltar sus asistencias, y solo esa llave las forma en
--   fila. Editar, si cambia el titulo, bloquea antes la publicacion del hilo
--   (FOR NO KEY UPDATE); si el evento ya no tiene hilo, abre uno nuevo despues
--   de la fila del evento. Cancelar no escribe publicaciones ni communities.
--   Ninguna de las dos toma comunidad:eventos:<comunidad>.
--   Las dos escriben la fila del evento una sola vez. Escribir otra vez la
--   version que la misma transaccion ya escribio vuelve a correr todas las FK
--   de community_events aunque sus columnas no cambien
--   (RI_FKey_fk_upd_check_required): FOR KEY SHARE del hilo, del perfil de
--   quien creo el evento y de communities, con la fila del evento ya tomada y
--   fuera de este orden. Con una sola escritura solo corre la FK que cambia:
--   la del hilo cuando editar abre uno nuevo, contra la publicacion que la
--   misma transaccion acaba de crear.
--   Sacar y quitar el veto (seccion 6) toman comunidad:membresia:<persona>
--   (la de quien sale, no la de quien actua) y despues
--   comunidad:mando:<comunidad>, como salir por alternar. Entre las dos,
--   sacar bloquea los enlaces activos que esa persona creo en la comunidad
--   (FOR UPDATE, por id): el orden de Enlaces. Con las llaves escribe la fila
--   del miembro (sus triggers: filas de evento y al final communities),
--   revoca esos enlaces (filas que ya tiene), luego sus solicitudes y al final
--   el veto.
--   Borrar una cuenta (seccion 7, delete_user_data) toma, antes de escribir
--   nada mas: comunidad:membresia:<persona> -> sus enlaces (FOR UPDATE, por
--   id; creada_por a NULL) -> comunidad:mando:<comunidad> de cada comunidad de
--   la que es duena, por id -> las filas de publicacion que el borrado escribe
--   y los hilos de los eventos del paso siguiente (FOR UPDATE, por id) -> las
--   filas de evento que escribe (FOR UPDATE, por id). Despues sigue su cuerpo
--   de siempre: el traspaso de mando (communities) y los borrados, cada uno en
--   su sitio.
-- Por que el evento va antes que communities: borrar una publicacion ya bloquea
-- el evento primero (la FK de su hilo corre antes que publicacion_cuenta), y
-- ocultarla o restaurarla tambien: la publicacion, luego el evento por el
-- trigger BEFORE evento_sigue_moderacion_del_hilo (seccion 1.14) y al final
-- communities por el AFTER publicacion_cuenta. Salir toma la llave de mando
-- primero y suelta asistencias antes de contar miembros (seccion 1.13).
-- Residuos conocidos, no se arreglan aqui. Son raros y no pierden datos, pero
-- NADA los reintenta solo: en cada uno Postgres aborta una de las dos
-- transacciones con 40P01 y quien la lanzo tiene que repetir la accion.
-- - Sale la duena: alternar llama a comunidad_traspasa_mando, que escribe
--   communities ANTES de soltar sus asistencias; se puede cruzar con quien
--   borre, oculte o restaure el hilo de un evento al que ella va, o con una
--   RPC de evento que no tome la llave de mando (editar y cancelar la toman).
--   Desde la seccion 7 tambien con delete_user_data de un miembro de esa
--   comunidad que va a ese evento, lo creo o escribio su hilo: el borrado
--   toma la fila del evento al principio y escribe communities despues (sus
--   publicaciones, su membresia), en el orden de arriba, y la salida de la
--   duena va al reves.
--   Si la duena se borra directo de auth.users, la llave de mando llega al
--   final: comunidad_releva_mando, AFTER DELETE de community_members, corre
--   despues de las acciones de las FK sobre su perfil, que ya bloquearon
--   communities (owner_id a NULL) y los eventos que creo (creado_por a NULL),
--   y segun el orden de la cola tambien los de sus asistencias y sus hilos. Se
--   puede cruzar con quien ya tenga la llave y espere una de esas filas:
--   alternar_membresia_comunidad, editar cuando abre un hilo nuevo, y editar o
--   cancelar uno de esos eventos.
--   Postgres aborta una con 40P01 y hay que repetirla.
-- - Acciones propias contra delete_user_data de la misma persona, desde otra
--   sesion. Las que toman comunidad:membresia:<persona> hacen fila con el
--   borrado, que toma esa llave lo primero: unirse o salir (alternar),
--   fundar, asistir, canjear y crear un enlace. Las que no la toman se pueden
--   cruzar si escriben una fila que apunta a su perfil (la FK toma el perfil
--   con FOR KEY SHARE) y despues esperan algo que el borrado ya tiene, porque
--   el borrado espera ese perfil al final, al borrarlo. Publicar, crear un
--   evento y editar uno que abre un hilo nuevo: el INSERT del hilo toma su
--   perfil (FK de author_id) antes de que publicacion_cuenta pida
--   communities; es el mismo cruce que ya tenia publicar_en_comunidad. Desde
--   la seccion 7, fijar una publicacion que el borrado ya tomo: el INSERT de
--   la fijada toma su perfil (FK de fijada_por) y despues espera la
--   publicacion. Y, tambien desde la seccion 7 y por otro camino, quitar su
--   like a una publicacion que el borrado ya tomo: quitarlo tiene la fila del
--   like y espera la publicacion (likes_count), y el borrado tiene la
--   publicacion y espera esa fila al borrar sus likes. Dar un like no se
--   cruza: su INSERT espera la publicacion antes de tomar el perfil (la FK de
--   post_id es la primera de community_post_likes). En todos, Postgres aborta
--   una con 40P01 y hay que repetirla. Avisar a alguien cuyo perfil se esta
--   borrando no se cruza: comunidad_notifica_varios toma los perfiles con FOR
--   KEY SHARE SKIP LOCKED y salta el que este bloqueado en ese instante, sin
--   aviso, en vez de esperarlo (seccion 3.1). Vale tambien para un borrado
--   directo de auth.users, que bloquea el perfil antes que communities.
-- - Canjear contra resolver_solicitud_union (seccion 2, A): canjear tiene la
--   llave de membresia y espera la fila de la solicitud pendiente; resolver
--   tiene esa fila y espera la llave. Postgres aborta una con 40P01 y hay que
--   repetirla.
-- - Sacar contra resolver_solicitud_union (seccion 6, el mismo ciclo que A):
--   si la persona tiene una pendiente suelta (un miembro activo no deberia
--   tenerla) y alguien del mando la acepta mientras otro la saca, resolver
--   tiene la fila de la solicitud y espera la llave de membresia, y sacar
--   tiene la llave y espera esa fila para cancelarla. Sin pendiente, sacar no
--   toca ninguna solicitud y no hay ciclo. Postgres aborta una con 40P01 y hay
--   que repetirla.
-- - Aceptar una solicitud contra delete_user_data de quien la pidio (seccion
--   7, el mismo ciclo que A): resolver tiene la fila de la solicitud y espera
--   la llave de membresia de quien la pidio; el borrado tomo esa llave lo
--   primero y espera esa fila al borrar sus solicitudes. Rechazarla no toma la
--   llave y no se cruza. Postgres aborta una con 40P01 y hay que repetirla.
-- - Canjear contra editar_visibilidad_comunidad(c, false) (seccion 2, B), con
--   una solicitud pendiente en una privada: canjear tiene la solicitud y espera
--   communities; abrir la comunidad tiene communities y espera las pendientes.
--   Postgres aborta una con 40P01 y hay que repetirla.
-- - Borrado directo de auth.users (el boton Delete user del Dashboard): no
--   pasa por delete_user_data, asi que no toma nada de la seccion 7 y
--   conserva los cruces que esa seccion le quita al borrado por RPC: C
--   (canjear tiene el enlace y espera communities; la cascada del perfil ya
--   tiene communities y el SET NULL de creada_por espera el enlace), la
--   salida, la expulsion o la asistencia de esa misma persona, y los del hilo
--   de un evento al que va, que creo o cuyo hilo escribio, con la doble
--   escritura de la fila de ese evento (la segunda vuelve a correr sus FK y
--   pide el hilo con FOR KEY SHARE teniendo ya la fila del evento). Lo de la
--   duena va ademas en "Sale la duena". Postgres aborta una con 40P01 y hay
--   que repetirla.
-- - Una publicacion y su madre contra delete_user_data (seccion 7). El paso de
--   las publicaciones las toma por id, sin mirar cual es la madre, y quien
--   escribe un comentario y despues su madre (ocultarlo, restaurarlo o
--   borrarlo: comentarios_count) o una madre y despues sus comentarios
--   (borrarla: la cascada) va siempre en el mismo sentido. Si la persona que
--   se borra escribio un comentario, ocultarlo, restaurarlo o borrarlo se
--   cruza cuando la madre tiene el id menor (nuevo: antes el borrado iba del
--   comentario a la madre, igual que ellos), y borrar la madre se cruza
--   cuando el comentario tiene el id menor (antes se cruzaba siempre). Quitar
--   un like de otra persona, u ocultar, restaurar o borrar su comentario, en
--   una publicacion de quien se borra se cruza como antes, pero desde el paso
--   de las publicaciones y no desde el borrado de sus publicaciones. Postgres
--   aborta una con 40P01 y hay que repetirla.
-- - Ventanas estrechas de la seccion 7. Una comunidad que la persona hereda
--   por un traspaso despues del paso de las llaves de mando: su traspaso pide
--   esa llave despues de las filas de publicacion y de evento, al reves que
--   quien ya la tiene y espera una de esas filas (salir, editar o cancelar un
--   evento). Y las filas que la persona crea desde otra sesion despues de los
--   pasos de las publicaciones y de los eventos (publicar y crear un evento no
--   toman su llave de membresia): el borrado las escribe sin haberlas tomado
--   antes, como hacia con todas antes de la seccion 7. Postgres aborta una con
--   40P01 y hay que repetirla.
-- Lo que cierra la seccion 7. delete_user_data toma, antes de escribir nada
-- mas, lo que va a tocar en el orden de arriba ("Borrar una cuenta"):
-- - la salida (por alternar o por una expulsion) y la asistencia de quien se
--   borra: los dos lados toman primero la misma llave de membresia y hacen
--   fila. Una expulsion bloquea ademas los enlaces de esa persona, igual que
--   el borrado y en el mismo orden;
-- - C, canjear contra el borrado de quien creo el enlace: el borrado bloquea
--   sus enlaces y les pone creada_por a NULL justo despues de la llave de
--   membresia, asi que, si espera un enlace, lo espera sin tener communities;
-- - borrar, ocultar o restaurar el hilo de un evento, o editar un evento que
--   se quedo sin hilo, contra el borrado de quien va a ese evento, lo creo o
--   escribio su hilo: los dos lados van publicacion -> evento -> communities.
--   Si la persona creo el evento y va a el, la cascada escribe su fila dos
--   veces y la segunda pide el hilo con FOR KEY SHARE, pero el borrado ya lo
--   tiene desde el paso de las publicaciones y no espera;
-- - un caso anterior a esta migracion: ocultar una publicacion de una duena
--   que borra su cuenta ya podia dar 40P01, porque el traspaso escribia
--   communities antes de que se borraran sus publicaciones. Ahora el borrado
--   toma sus publicaciones antes del traspaso.
-- Los borrados se quedan donde estaban; solo se adelantan los bloqueos. No
-- bastaba con adelantar el borrado de las asistencias: si la persona escribio
-- el hilo de un evento al que va, el evento quedaria antes que la publicacion,
-- al reves que al ocultar. Tampoco con adelantar el de sus publicaciones:
-- borrar una visible del muro escribe communities antes de las filas de
-- evento.
-- Los arreglos de fondo de A y B reescriben funciones que ya existen, fuera de
-- lo que permite D13: lo decide Pedro. Resolver tomaria la llave de membresia
-- antes de bloquear la solicitud, y eso quitaria tambien sus cruces con sacar
-- y con el borrado de quien pidio; editar_visibilidad cancelaria las
-- pendientes antes de escribir communities.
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
      'vicino_guard.bloqueados_conmigo()',
      'public.comunidad_notifica(uuid, text, text, text, jsonb)',
      'public.alternar_membresia_comunidad(uuid)',
      'public.solicitar_union_comunidad(uuid, text)',
      'public.resolver_solicitud_union(uuid, boolean)',
      'public.comunidad_traspasa_mando(uuid, uuid)',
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
-- oculto_por_moderacion es la regla de D3 "si la moderacion oculta el hilo,
-- el evento deja de verse". Es una marca del evento y no se lee del hilo:
-- borrar el hilo (post_id en NULL) no debe devolver un evento que la
-- moderacion bajo. Solo la escribe el trigger de 1.14, que la copia de
-- community_posts.is_hidden al ocultar o restaurar el hilo.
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
  oculto_por_moderacion  boolean not null default false,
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
  'Eventos de una comunidad (D3). Los crea, edita y cancela el mando por RPC; los ve quien puede ver la comunidad, salvo con oculto_por_moderacion. Es de la comunidad, no de quien lo creo (creado_por SET NULL). post_id es su hilo en el muro: si se borra la publicacion, post_id queda NULL y el evento sigue. Sin grants ni policies.';
comment on column public.community_events.oculto_por_moderacion is
  'true mientras la moderacion tenga oculto su hilo. Lo escribe solo el trigger evento_sigue_moderacion_del_hilo (1.14), que copia community_posts.is_hidden del hilo al ocultarlo o restaurarlo. Borrar el hilo no lo toca: si se oculto y despues se borro, el evento sigue oculto. Con true, ninguna lectura ni la vista previa lo muestran, tampoco al mando; cancelarlo sigue funcionando.';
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
         -- Organizadores (20261207100000):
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
  'Tabla de cuotas del producto, en un solo sitio. membresias_vivas x pagina_muro = 600 es la cota dura del fan-out del muro unificado. Desde 20260912240000 incluye moderadores_24h; desde 20260916140000, imagenes_por_publicacion (4) y ruta_imagen_caracteres (512); desde 20261207100000, los topes de organizadores: invitaciones_vigentes (10) e invitaciones_24h (20) por comunidad, eventos_24h (5) y eventos_proximos (30) por comunidad, fijadas (3) por comunidad y aviso_cambio_minutos (60) por evento. DOS CLAVES SIGUEN AQUI SIN APLICARSE, a proposito: comunidades_fundadas_24h y centros_24h (mas centro_radio_metros) se conservan para que una llamada olvidada devuelva un numero en vez de un 22023, pero fundar ya no tiene ventana de 24 h y mover el centro no tiene limite de veces ni de distancia. Una clave desconocida lanza 22023 a proposito.';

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
-- despues, una salida tendria communities y esperaria un evento mientras
-- quien borra, oculta o restaura el hilo de ese evento tiene la publicacion y
-- el evento y espera communities (publicacion_cuenta): 40P01. Editar y
-- cancelar un evento no entran en ese cruce: toman primero la llave de mando,
-- como la salida por alternar_membresia_comunidad, y se forman en fila con
-- ella.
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

-- ---------------------------------------------------------------------------
-- 1.14 El evento sigue la moderacion de su hilo (D3). Si la moderacion oculta
-- la publicacion del hilo (community_posts.is_hidden), el evento queda con
-- oculto_por_moderacion = true y deja de verse en toda lectura y en la vista
-- previa, tambien para el mando; restaurar la publicacion lo devuelve.
-- Cancelar el evento sigue funcionando.
--
-- La marca vive en el evento porque el hilo se puede borrar: si la moderacion
-- lo oculta y despues alguien lo borra (su autora con
-- eliminar_publicacion_comunidad, o delete_user_data), la FK deja post_id en
-- NULL y un filtro que mirara el hilo devolveria el evento. Por eso el trigger
-- es solo de UPDATE: borrar el hilo no toca la marca, y sigue sin haber
-- trigger de borrado (D3). Un evento cuyo hilo se oculto y despues se borro se
-- queda oculto; el mando lo puede cancelar.
--
-- Solo la moderacion escribe is_hidden de una publicacion:
-- moderate_set_content_hidden (el panel, para ocultar y restaurar),
-- auto_hide_on_threshold y handle_child_safety_report (20260912220000). El
-- cliente no tiene UPDATE sobre esa columna.
--
-- ORDEN DE CANDADOS. Es BEFORE ROW: el UPDATE ya tiene la fila de la
-- publicacion, este trigger bloquea la del evento, y solo despues el AFTER
-- publicacion_cuenta bloquea la de communities. Es el orden de la cabecera
-- (publicacion, evento, communities), el mismo de borrar una publicacion y,
-- desde la seccion 7, el de delete_user_data. El WHEN no toca el evento si
-- is_hidden no cambia (otro reporte sobre una publicacion ya oculta). La
-- prueba "el evento toma la moderacion de su hilo en un trigger BEFORE solo de
-- UPDATE" lo fija en pg_trigger.
-- ---------------------------------------------------------------------------
create or replace function public.evento_sigue_moderacion_del_hilo()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
BEGIN
  UPDATE public.community_events
     SET oculto_por_moderacion = NEW.is_hidden
   WHERE post_id = NEW.id;
  RETURN NEW;
END;
$function$;

comment on function public.evento_sigue_moderacion_del_hilo() is
  'BEFORE UPDATE OF is_hidden en community_posts, solo cuando is_hidden cambia (trigger evento_sigue_moderacion_del_hilo). Copia is_hidden de la publicacion a community_events.oculto_por_moderacion del evento del que es hilo: ocultarla baja el evento y restaurarla lo devuelve. Borrar el hilo no toca la marca (no hay trigger de borrado). BEFORE para bloquear el evento antes de que publicacion_cuenta bloquee communities. No concedida a nadie.';

revoke all on function public.evento_sigue_moderacion_del_hilo() from public, anon, authenticated;

drop trigger if exists evento_sigue_moderacion_del_hilo on public.community_posts;
create trigger evento_sigue_moderacion_del_hilo
  before update of is_hidden on public.community_posts
  for each row
  when (OLD.is_hidden IS DISTINCT FROM NEW.is_hidden)
  execute function public.evento_sigue_moderacion_del_hilo();


-- ===========================================================================
-- 2. INVITACIONES (D2)
--
-- Enlaces para entrar a una comunidad. Los crea, lista y revoca el mando
-- (owner o moderador, es_moderador_de_comunidad) y los canjea cualquiera con
-- sesion. La vista previa del enlace la pide el servidor con service_role,
-- para quien abre el enlace sin sesion: anon y authenticated no la ejecutan.
--
-- Un enlace es VIGENTE si no esta revocado, no ha caducado (expira_at > now())
-- y no esta agotado (sin tope, o usos < max_usos). Los topes de crear son por
-- comunidad: invitaciones_vigentes a la vez e invitaciones_24h creados en
-- 24 h, revocados incluidos.
--
-- ORDEN DE LLAVES (cabecera). canjear toma comunidad:membresia:<usuario>,
-- luego la fila del enlace FOR UPDATE, y la llave de mando solo dentro de
-- alternar_membresia_comunidad. crear toma comunidad:membresia:<quien crea>
-- y despues comunidad:invitar:<comunidad>, ninguna otra, y lo revisa todo
-- con las dos tomadas (2.1); no bloquea filas de enlace, solo inserta la
-- suya. revocar solo actualiza la fila, sin llaves. Sacar (seccion 6)
-- bloquea las filas activas de quien sale, por id, entre su llave de
-- membresia y la de mando. Ninguna toma la llave de mando y despues una fila
-- de enlace, ni la de invitar y despues una de membresia.
--
-- Residuos conocidos de canjear, no se arreglan aqui (copiados en la
-- cabecera). Son raros y no pierden datos, pero NADA los reintenta solo: en
-- los dos Postgres aborta una de las dos transacciones con 40P01 y quien la
-- lanzo tiene que repetir la accion.
-- A. Contra resolver_solicitud_union. Con la llave de membresia ya tomada,
--    canjear un enlace directo de una privada pasa a aceptada la solicitud
--    pendiente de quien canjea; resolver_solicitud_union bloquea esa misma fila
--    y despues pide la llave para aceptar. Si un moderador acepta la solicitud
--    en el mismo instante en que la persona canjea, Postgres aborta una de las
--    dos con 40P01 y hay que repetirla; al repetir, la persona ya es miembro.
-- B. Contra editar_visibilidad_comunidad(c, false). El mismo caso (privada,
--    enlace directo, solicitud pendiente) mientras la duena abre la comunidad:
--    canjear bloquea la solicitud y despues communities (el alta de alternar
--    dispara comunidad_cuenta_miembros); abrirla escribe communities y despues
--    cancela las pendientes. Postgres aborta una de las dos con 40P01 y hay que
--    repetirla. Lo impone el orden que fija el plan para canjear: llave,
--    enlace, pendiente a aceptada y luego alternar.
-- C, contra delete_user_data de quien creo el enlace, ya no se cruza: el
-- borrado (seccion 7) toma la llave de membresia de esa persona, bloquea sus
-- enlaces por id y les pone creada_por a NULL antes de escribir communities,
-- el orden de Enlaces. Si canjear tiene el enlace, el borrado lo espera sin
-- tener communities. El borrado directo de auth.users no pasa por ahi y lo
-- conserva (cabecera).
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- 2.1 crear_invitacion_comunidad: el mando crea un enlace. Caduca a los 7, 30,
-- 90 o 365 dias; max_usos NULL = sin tope (si va, de 1 a 5000). entra_directo
-- solo cuenta en una privada (ver el comentario de la columna) y no admite
-- NULL: true abriria la privada, asi que sin valor no se adivina. En una
-- publica se guarda false diga lo que diga p_entra_directo: mientras sea
-- publica no cambia nada (canjear entra directo igual), y si despues pasa a
-- privada, el enlace crea una solicitud en vez de saltarsela. En una privada
-- se guarda tal cual. Sin trigger en communities que voltee los enlaces al
-- cambiar la visibilidad: tomaria la fila de la comunidad y despues filas de
-- enlace, al reves que canjear.
--
-- Orden: sesion y datos (22023); la llave comunidad:membresia:<quien crea> y
-- despues comunidad:invitar:<comunidad>; ya con las dos tomadas, cuenta no
-- suspendida, mando (42501), comunidad viva (P0002), caducidad, tope de usos
-- y los topes de la comunidad, en ese orden. La de membresia es la que toma
-- sacar (seccion 6) con quien sale, antes de buscar sus enlaces, asi que un
-- enlace que se crea mientras sacan a quien lo crea hace fila con la
-- expulsion: si crear toma la llave primero, sacar ve el enlace nuevo y lo
-- revoca; si la toma despues, crear ya no encuentra el mando y falla con
-- 42501. La de invitar serializa dos creaciones de la misma comunidad, para
-- que las dos no lean el mismo conteo de vigentes.
-- ---------------------------------------------------------------------------
create or replace function public.crear_invitacion_comunidad(
  p_community_id  uuid,
  p_dias          integer default 30,
  p_max_usos      integer default null,
  p_entra_directo boolean default true
)
returns jsonb
language plpgsql
volatile security definer
set search_path to 'public'
as $function$
DECLARE
  v_viewer     UUID;
  v_disponible BOOLEAN;
  v_privada    BOOLEAN;
  v_n          INT;
  v_id         UUID;
  v_token      TEXT;
  v_expira     TIMESTAMPTZ;
BEGIN
  v_viewer := (SELECT auth.uid());
  IF v_viewer IS NULL THEN
    RAISE EXCEPTION 'Necesitas iniciar sesion.' USING ERRCODE = '42501';
  END IF;
  IF p_community_id IS NULL OR p_entra_directo IS NULL THEN
    RAISE EXCEPTION 'Faltan datos.' USING ERRCODE = '22023';
  END IF;

  -- Primero la llave de quien crea (la que toma sacar con quien sale) y
  -- despues la de la comunidad. Todo lo que sigue se revisa con las dos.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('comunidad:membresia:' || v_viewer::text, 0));
  PERFORM pg_advisory_xact_lock(
    hashtextextended('comunidad:invitar:' || p_community_id::text, 0));

  IF (SELECT vicino_guard.cuenta_suspendida()) THEN
    RAISE EXCEPTION 'Tu cuenta esta suspendida.' USING ERRCODE = '42501';
  END IF;
  IF public.es_moderador_de_comunidad(p_community_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'Solo quien administra la comunidad puede hacer esto.' USING ERRCODE = '42501';
  END IF;

  SELECT (c.is_hidden = FALSE AND c.archived_at IS NULL), c.es_privada
    INTO v_disponible, v_privada
    FROM public.communities c
   WHERE c.id = p_community_id;
  IF v_disponible IS NOT TRUE THEN
    RAISE EXCEPTION 'Esa comunidad no esta disponible.' USING ERRCODE = 'P0002';
  END IF;

  IF p_dias IS NULL OR p_dias NOT IN (7, 30, 90, 365) THEN
    RAISE EXCEPTION 'Caducidad invalida: elige 7, 30, 90 o 365 dias.' USING ERRCODE = '22023';
  END IF;
  IF p_max_usos IS NOT NULL AND p_max_usos NOT BETWEEN 1 AND 5000 THEN
    RAISE EXCEPTION 'El tope de usos va de 1 a 5000.' USING ERRCODE = '22023';
  END IF;

  -- Vigentes: sin revocar, sin caducar y sin agotar.
  SELECT count(*) INTO v_n
    FROM public.community_invites i
   WHERE i.community_id = p_community_id
     AND i.revocada_at IS NULL
     AND i.expira_at > now()
     AND (i.max_usos IS NULL OR i.usos < i.max_usos);
  IF v_n >= public.comunidades_limite('invitaciones_vigentes') THEN
    RAISE EXCEPTION 'Ya hay % enlaces activos. Revoca alguno para crear otro.',
                    public.comunidades_limite('invitaciones_vigentes')
      USING ERRCODE = '23514';
  END IF;

  -- Creados en 24 h, revocados incluidos: revocar no da para crear sin fin.
  SELECT count(*) INTO v_n
    FROM public.community_invites i
   WHERE i.community_id = p_community_id
     AND i.created_at > now() - interval '24 hours';
  IF v_n >= public.comunidades_limite('invitaciones_24h') THEN
    RAISE EXCEPTION 'Ya se crearon % enlaces hoy en esta comunidad. Intentalo manana.',
                    public.comunidades_limite('invitaciones_24h')
      USING ERRCODE = '23514';
  END IF;

  -- 64 caracteres hex: dos gen_random_uuid() sin guiones.
  v_token  := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  v_expira := now() + make_interval(days => p_dias);

  -- En una publica, false aunque se pida true: si despues se cierra, el enlace
  -- pide entrar en vez de abrirla. es_privada es NOT NULL y p_entra_directo ya
  -- se valido, asi que el AND nunca da NULL.
  INSERT INTO public.community_invites
         (community_id, token, creada_por, expira_at, max_usos, entra_directo)
  VALUES (p_community_id, v_token, v_viewer, v_expira, p_max_usos, v_privada AND p_entra_directo)
  RETURNING id INTO v_id;

  RETURN jsonb_build_object('invite_id', v_id, 'token', v_token, 'expira_at', v_expira);
END;
$function$;

comment on function public.crear_invitacion_comunidad(uuid, integer, integer, boolean) is
  'El mando (owner o moderador) crea un enlace de invitacion y recibe {invite_id, token, expira_at}. Orden: sesion, datos (22023), llave comunidad:membresia:<quien crea> y despues comunidad:invitar:<comunidad>; con las dos tomadas, cuenta no suspendida, mando (42501), comunidad viva (P0002), caducidad de 7, 30, 90 o 365 dias, tope de usos NULL o de 1 a 5000 y los topes de la comunidad. La llave de membresia es la que toma expulsar_miembro_comunidad con quien sale antes de buscar sus enlaces: un enlace creado mientras sacan a quien lo crea lo revoca la expulsion, o crear ya no encuentra el mando (42501). entra_directo no NULL, y en una comunidad publica se guarda false aunque se pida true (si despues pasa a privada, el enlace crea una solicitud); en una privada, tal cual. Topes por comunidad, con la llave de invitar: invitaciones_vigentes vigentes (sin revocar, sin caducar y sin agotar) e invitaciones_24h creados en 24 h, revocados incluidos.';

revoke all on function public.crear_invitacion_comunidad(uuid, integer, integer, boolean) from public, anon, authenticated;
grant execute on function public.crear_invitacion_comunidad(uuid, integer, integer, boolean) to authenticated;

-- ---------------------------------------------------------------------------
-- 2.2 revocar_invitacion_comunidad: el mando de la comunidad del enlace lo
-- apaga. Solo actualiza la fila, sin llaves. Revocar dos veces no falla y no
-- mueve la fecha de la primera.
-- ---------------------------------------------------------------------------
create or replace function public.revocar_invitacion_comunidad(p_invite_id uuid)
returns jsonb
language plpgsql
volatile security definer
set search_path to 'public'
as $function$
DECLARE
  v_viewer    UUID;
  v_comunidad UUID;
BEGIN
  v_viewer := (SELECT auth.uid());
  IF v_viewer IS NULL THEN
    RAISE EXCEPTION 'Necesitas iniciar sesion.' USING ERRCODE = '42501';
  END IF;

  SELECT i.community_id INTO v_comunidad
    FROM public.community_invites i
   WHERE i.id = p_invite_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Este enlace no existe o ya no esta disponible.' USING ERRCODE = 'P0002';
  END IF;
  IF public.es_moderador_de_comunidad(v_comunidad) IS NOT TRUE THEN
    RAISE EXCEPTION 'Solo quien administra la comunidad puede hacer esto.' USING ERRCODE = '42501';
  END IF;

  UPDATE public.community_invites i
     SET revocada_at = now()
   WHERE i.id = p_invite_id
     AND i.revocada_at IS NULL;

  RETURN jsonb_build_object('revocada', TRUE);
END;
$function$;

comment on function public.revocar_invitacion_comunidad(uuid) is
  'El mando de la comunidad del enlace lo revoca y recibe {revocada: true}. Solo actualiza la fila (sin llaves de asesoria); revocar dos veces no falla y conserva la fecha de la primera. Un enlace revocado ya no se canjea, salvo quien ya es miembro (ya_eras_miembro).';

revoke all on function public.revocar_invitacion_comunidad(uuid) from public, anon, authenticated;
grant execute on function public.revocar_invitacion_comunidad(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 2.3 invitaciones_de_comunidad: los enlaces de una comunidad para el mando,
-- los 50 mas nuevos, revocados, caducados y agotados incluidos (la app dice
-- el estado de cada uno). Es la unica forma de volver a ver un token.
-- ---------------------------------------------------------------------------
create or replace function public.invitaciones_de_comunidad(p_community_id uuid)
returns table (
  invite_id     uuid,
  token         text,
  created_at    timestamptz,
  expira_at     timestamptz,
  max_usos      integer,
  usos          integer,
  entra_directo boolean,
  revocada_at   timestamptz
)
language plpgsql
stable security definer
set search_path to 'public'
as $function$
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Necesitas iniciar sesion.' USING ERRCODE = '42501';
  END IF;
  IF public.es_moderador_de_comunidad(p_community_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'Solo quien administra la comunidad puede hacer esto.' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
    SELECT i.id, i.token, i.created_at, i.expira_at, i.max_usos, i.usos,
           i.entra_directo, i.revocada_at
      FROM public.community_invites i
     WHERE i.community_id = p_community_id
     ORDER BY i.created_at DESC, i.id DESC
     LIMIT 50;
END;
$function$;

comment on function public.invitaciones_de_comunidad(uuid) is
  'Los 50 enlaces mas nuevos de una comunidad, con su token, para su mando (owner o moderador; 42501 si no). Incluye revocados, caducados y agotados.';

revoke all on function public.invitaciones_de_comunidad(uuid) from public, anon, authenticated;
grant execute on function public.invitaciones_de_comunidad(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 2.4 canjear_invitacion_comunidad: quien abre el enlace entra o pide entrar.
--
-- Entra por las puertas de siempre (alternar_membresia_comunidad y
-- solicitar_union_comunidad), asi que aplican sus reglas: suspension, bloqueo
-- con quien manda, 20 comunidades vivas, 10 altas en 24 h y la cuota de
-- solicitudes. El veto lo revisa antes, para no gastar un uso.
--
-- En una privada con entrada directa, el enlace es un pase por adelantado del
-- mando: la solicitud pendiente de quien canjea pasa a aceptada (o se inserta
-- una ya aceptada), resuelta por quien creo el enlace, y despues entra con
-- alternar_membresia_comunidad. Asi, si sale, vuelve como quien entro por
-- solicitud. Si una puerta falla, la transaccion entera se deshace, esa
-- solicitud aceptada incluida.
--
-- Un uso por persona y enlace: solo el primer canje que termina en miembro o
-- solicitud deja fila en community_invite_redemptions y suma a usos. Quien ya
-- lo canjeo puede volver a entrar con el mismo enlace aunque este agotado.
-- ---------------------------------------------------------------------------
create or replace function public.canjear_invitacion_comunidad(p_token text)
returns jsonb
language plpgsql
volatile security definer
set search_path to 'public'
as $function$
DECLARE
  v_viewer     UUID;
  v_invite     UUID;
  v_comunidad  UUID;
  v_creada_por UUID;
  v_expira     TIMESTAMPTZ;
  v_max        INT;
  v_usos       INT;
  v_directo    BOOLEAN;
  v_revocada   TIMESTAMPTZ;
  v_owner      UUID;
  v_privada    BOOLEAN;
  v_disponible BOOLEAN;
  v_es_dueno   BOOLEAN;
  v_pase       BOOLEAN;
  v_ya_canjeo  BOOLEAN;
  v_resultado  TEXT;
  v_solicitud  JSONB;
BEGIN
  -- 1. Sesion, y un token con otra forma ni se busca.
  v_viewer := (SELECT auth.uid());
  IF v_viewer IS NULL THEN
    RAISE EXCEPTION 'Necesitas iniciar sesion.' USING ERRCODE = '42501';
  END IF;
  IF p_token IS NULL OR p_token !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Este enlace no existe o ya no esta disponible.' USING ERRCODE = 'P0002';
  END IF;

  -- 2. La llave de membresia de quien canjea (la misma que toman las puertas)
  -- y despues la fila del enlace: dos canjes del ultimo uso se forman aqui.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('comunidad:membresia:' || v_viewer::text, 0));

  SELECT i.id, i.community_id, i.creada_por, i.expira_at, i.max_usos, i.usos,
         i.entra_directo, i.revocada_at
    INTO v_invite, v_comunidad, v_creada_por, v_expira, v_max, v_usos,
         v_directo, v_revocada
    FROM public.community_invites i
   WHERE i.token = p_token
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Este enlace no existe o ya no esta disponible.' USING ERRCODE = 'P0002';
  END IF;

  -- 3. La comunidad sigue viva.
  SELECT c.owner_id, c.es_privada, (c.is_hidden = FALSE AND c.archived_at IS NULL)
    INTO v_owner, v_privada, v_disponible
    FROM public.communities c
   WHERE c.id = v_comunidad;
  IF v_disponible IS NOT TRUE THEN
    RAISE EXCEPTION 'Esa comunidad no esta disponible.' USING ERRCODE = 'P0002';
  END IF;

  -- 4. Quien ya esta dentro entra a la comunidad sin gastar uso, aunque el
  -- enlace este revocado, caducado o agotado.
  IF EXISTS (SELECT 1
               FROM public.community_members m
              WHERE m.community_id = v_comunidad
                AND m.user_id      = v_viewer
                AND m.left_at IS NULL) THEN
    RETURN jsonb_build_object('community_id', v_comunidad, 'resultado', 'ya_eras_miembro');
  END IF;

  -- 5. Revocado, caducado.
  IF v_revocada IS NOT NULL THEN
    RAISE EXCEPTION 'Este enlace ya no esta activo. Pide uno nuevo a quien te lo compartio.'
      USING ERRCODE = 'P0002';
  END IF;
  IF v_expira <= now() THEN
    RAISE EXCEPTION 'Este enlace ya caduco. Pide uno nuevo a quien te lo compartio.'
      USING ERRCODE = 'P0002';
  END IF;

  -- 6. Vetado: antes que el tope, para que no gaste un uso.
  IF EXISTS (SELECT 1
               FROM public.community_bans b
              WHERE b.community_id = v_comunidad
                AND b.user_id      = v_viewer) THEN
    RAISE EXCEPTION 'No puedes unirte a esa comunidad.' USING ERRCODE = '42501';
  END IF;

  -- 7. Agotado, salvo para quien ya lo canjeo: su uso ya esta contado.
  v_ya_canjeo := EXISTS (SELECT 1
                           FROM public.community_invite_redemptions r
                          WHERE r.invite_id = v_invite
                            AND r.user_id   = v_viewer);
  IF NOT v_ya_canjeo AND v_max IS NOT NULL AND v_usos >= v_max THEN
    RAISE EXCEPTION 'Este enlace ya se uso todas las veces permitidas. Pide uno nuevo a quien te lo compartio.'
      USING ERRCODE = 'P0002';
  END IF;

  -- 8. Las puertas de siempre.
  IF NOT v_privada THEN
    PERFORM public.alternar_membresia_comunidad(v_comunidad);
    v_resultado := 'miembro';
  ELSE
    v_es_dueno := COALESCE(v_owner = v_viewer, FALSE);
    v_pase     := public.solicitud_aceptada_vigente(v_comunidad, v_viewer);

    IF v_directo OR v_pase OR v_es_dueno THEN
      -- Sin pase, el enlace lo da: la pendiente pasa a aceptada o se inserta
      -- una ya aceptada, resuelta por quien creo el enlace. Al dueno no le
      -- hace falta (alternar lo deja entrar).
      IF NOT v_pase AND NOT v_es_dueno THEN
        UPDATE public.community_join_requests r
           SET status      = 'aceptada',
               resolved_at = now(),
               resolved_by = v_creada_por
         WHERE r.community_id = v_comunidad
           AND r.user_id      = v_viewer
           AND r.status       = 'pendiente';
        IF NOT FOUND THEN
          INSERT INTO public.community_join_requests
                 (community_id, user_id, status, resolved_at, resolved_by)
          VALUES (v_comunidad, v_viewer, 'aceptada', now(), v_creada_por);
        END IF;
      END IF;

      PERFORM public.alternar_membresia_comunidad(v_comunidad);
      v_resultado := 'miembro';
    ELSE
      v_solicitud := public.solicitar_union_comunidad(v_comunidad, NULL);
      v_resultado := CASE WHEN (v_solicitud ->> 'repetida')::boolean
                          THEN 'ya_habias_solicitado'
                          ELSE 'solicitud' END;
    END IF;
  END IF;

  -- 9. El primer canje de esta persona gasta un uso.
  IF NOT v_ya_canjeo AND v_resultado IN ('miembro', 'solicitud') THEN
    INSERT INTO public.community_invite_redemptions (invite_id, user_id, resultado)
    VALUES (v_invite, v_viewer, v_resultado)
    ON CONFLICT (invite_id, user_id) DO NOTHING;
    IF FOUND THEN
      UPDATE public.community_invites i
         SET usos = i.usos + 1
       WHERE i.id = v_invite;
    END IF;
  END IF;

  RETURN jsonb_build_object('community_id', v_comunidad, 'resultado', v_resultado);
END;
$function$;

comment on function public.canjear_invitacion_comunidad(text) is
  'Canjea un enlace de invitacion y devuelve {community_id, resultado}: miembro, solicitud, ya_eras_miembro o ya_habias_solicitado. Orden: sesion y forma del token; llave comunidad:membresia:<usuario> y la fila del enlace FOR UPDATE; comunidad viva; quien ya es miembro recibe ya_eras_miembro sin gastar uso; revocado y caducado; veto; agotado (salvo quien ya lo canjeo). Entra por alternar_membresia_comunidad (publica, o privada con entrada directa, pase vigente o dueno; sin pase, su solicitud queda aceptada por quien creo el enlace) o pide entrar con solicitar_union_comunidad (privada sin entrada directa). Solo el primer canje que da miembro o solicitud deja fila en community_invite_redemptions y suma a usos.';

revoke all on function public.canjear_invitacion_comunidad(text) from public, anon, authenticated;
grant execute on function public.canjear_invitacion_comunidad(text) to authenticated;

-- ---------------------------------------------------------------------------
-- 2.5 vista_invitacion_comunidad: lo que pinta /comunidades/unirse antes de
-- canjear, tambien para quien no tiene sesion. Solo service_role.
--
-- estado sigue el orden de canjear: no_disponible (comunidad oculta o
-- archivada), revocada, caducada, agotada, vigente. Solo un enlace vigente
-- dice algo mas; con cualquier otro estado el resto va en NULL, porque la
-- pagina solo muestra el aviso y revocar el enlace es la defensa si se filtra.
-- Cero filas si el token no existe o tiene otra forma.
--
-- La foto y los datos salen aunque la comunidad sea privada: quien tiene el
-- enlace ya fue invitado. El organizador, solo con la regla de D5
-- (organizador_id = owner_id y su perfil no oculto). El evento, solo en una
-- publica: el proximo que no esta cancelado, ni terminado
-- (comunidad_evento_fin), ni oculto por moderacion (oculto_por_moderacion,
-- seccion 1.14). Se decide con los datos del propio evento, sin join a su
-- hilo: un evento cuyo hilo se oculto y despues se borro sigue sin salir (D3).
-- ---------------------------------------------------------------------------
create or replace function public.vista_invitacion_comunidad(p_token text)
returns table (
  estado             text,
  nombre             text,
  foto_path          text,
  categoria_id       text,
  es_privada         boolean,
  miembros_count     integer,
  organizador_id     uuid,
  organizador_nombre text,
  evento_titulo      text,
  evento_inicia_at   timestamptz,
  evento_lugar       text
)
language sql
stable security definer
set search_path to 'public'
as $function$
  select e.estado,
         case when e.estado = 'vigente' then c.nombre end,
         case when e.estado = 'vigente' then c.foto_path end,
         case when e.estado = 'vigente' then c.categoria_id end,
         case when e.estado = 'vigente' then c.es_privada end,
         case when e.estado = 'vigente' then c.miembros_count end,
         org.id,
         org.nombre,
         ev.titulo,
         ev.inicia_at,
         ev.lugar_nombre
    from public.community_invites i
    join public.communities c on c.id = i.community_id
   cross join lateral (
     select case
              when c.is_hidden or c.archived_at is not null then 'no_disponible'
              when i.revocada_at is not null then 'revocada'
              when i.expira_at <= now() then 'caducada'
              when i.max_usos is not null and i.usos >= i.max_usos then 'agotada'
              else 'vigente'
            end as estado
   ) e
    left join lateral (
      select pr.id,
             public.profile_public_name(pr.nombre, pr.es_vendedor, pr.seller_type, pr.nombre_negocio) as nombre
        from public.profiles pr
       where e.estado = 'vigente'
         and c.organizador_id = c.owner_id
         and pr.id = c.organizador_id
         and pr.is_hidden = false
   ) org on true
    left join lateral (
      select x.titulo, x.inicia_at, x.lugar_nombre
        from public.community_events x
       where e.estado = 'vigente'
         and c.es_privada = false
         and x.community_id = c.id
         and x.cancelado_at is null
         and x.oculto_por_moderacion = false
         and public.comunidad_evento_fin(x.inicia_at, x.termina_at) >= now()
       order by x.inicia_at, x.id
       limit 1
   ) ev on true
   where p_token ~ '^[0-9a-f]{64}$'
     and i.token = p_token;
$function$;

comment on function public.vista_invitacion_comunidad(text) is
  'Vista previa de un enlace de invitacion para la pagina de unirse, tambien sin sesion. Solo service_role. estado: no_disponible, revocada, caducada, agotada o vigente (orden de canjear); solo con vigente salen nombre, foto, categoria, privacidad, miembros, el organizador con la regla de D5 y, si la comunidad es publica, su proximo evento sin cancelar, ni terminar, ni oculto por moderacion (por los datos del propio evento, sin join a su hilo). Cero filas si el token no existe o tiene otra forma.';

revoke all on function public.vista_invitacion_comunidad(text) from public, anon, authenticated;
grant execute on function public.vista_invitacion_comunidad(text) to service_role;


-- ===========================================================================
-- 3. EVENTOS (D3, D8 y D9): crear, ver, asistir, editar y cancelar
--
-- Un evento es de la comunidad, no de quien lo creo. Lo crea, lo edita y lo
-- cancela el mando (owner o moderador, es_moderador_de_comunidad); cancelarlo
-- tambien lo puede un admin o moderador de VICINO. Cada evento abre su hilo en
-- el muro: una publicacion de quien lo crea, con el titulo como unico texto y
-- sin imagenes, que no gasta la cuota de publicaciones (los eventos tienen sus
-- propios topes, eventos_24h y eventos_proximos).
--
-- LOS AVISOS (D8), tipo comunidad_evento con data {community_id, event_id,
-- accion}: "nuevo" a los miembros activos; "cambio" y "cancelado" a quien
-- marco "Asistire". Nunca a quien hizo la accion, a perfiles ocultos ni a
-- quien tenga bloqueo con quien hizo la accion, y solo si el evento se ve: la
-- comunidad esta viva y el evento no esta oculto por moderacion. "cancelado",
-- ademas, solo si el evento no ha terminado (un evento terminado ya no se
-- edita). La fecha va en hora de Puebla, UTC-6 todo el ano.
--
-- QUIEN VE UN EVENTO. Toda lectura (eventos_de_comunidad, detalle_evento,
-- eventos_de_publicaciones, asistentes_de_evento, y el calendario, que lee
-- detalle_evento) pide dos cosas, con los datos del propio evento y sin mirar
-- su hilo:
--   - comunidad_ve_eventos(community_id): hay sesion, la comunidad esta viva y
--     la persona es miembro activo, o la comunidad es publica y no hay bloqueo
--     con su dueno. La suspension de quien lo creo o un bloqueo con el no lo
--     esconden (D3).
--   - oculto_por_moderacion = false (seccion 1.14). Sin excepcion para el
--     mando: un evento oculto no lo ve nadie.
-- Los cancelados si se leen: eventos_de_comunidad los incluye y
-- detalle_evento los devuelve con cancelado_at.
--
-- ORDEN DE LLAVES (cabecera). crear_evento_comunidad toma solo
-- comunidad:eventos:<comunidad>, antes de contar los topes; despues inserta
-- el hilo (publicacion_cuenta escribe communities) y al final el evento, una
-- fila nueva: no bloquea ninguna fila de evento que ya exista.
-- alternar_asistencia_evento toma comunidad:membresia:<usuario> y despues la
-- fila del evento con FOR UPDATE, el mismo orden que salir de la comunidad;
-- la asistencia que entra o sale solo escribe esa fila (el trigger
-- evento_cuenta_asistentes), nunca communities ni una publicacion.
-- editar_evento_comunidad y cancelar_evento_comunidad toman
-- comunidad:mando:<comunidad> y despues la fila del evento con FOR UPDATE;
-- editar, si cambia el titulo, bloquea entre las dos la publicacion del hilo
-- (FOR NO KEY UPDATE), y si abre un hilo nuevo lo inserta despues del evento.
-- Las lecturas no bloquean nada.
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- 3.1 comunidad_notifica_varios: el mismo aviso a muchas personas en una sola
-- sentencia, con la forma exacta de comunidad_notifica (mismas columnas).
-- Salta los NULL, los repetidos, los perfiles ocultos y los ids sin perfil, y
-- devuelve cuantos avisos escribio.
--
-- La misma sentencia toma los perfiles con FOR KEY SHARE SKIP LOCKED (el
-- candado que la FK de notifications.user_id iba a pedir de todos modos): un
-- perfil que otra transaccion tiene bloqueado FOR UPDATE en ese instante se
-- salta y no recibe aviso, en vez de esperarlo. Eso cubre un perfil que se
-- esta borrando, tambien fuera de delete_user_data (un usuario borrado de
-- auth.users bloquea su perfil y despues, por la cascada a
-- community_members, espera communities, que crear_evento_comunidad ya
-- tiene): sin SKIP LOCKED los dos se esperaban y, si Postgres elegia abortar
-- con 40P01 a quien avisaba, el error se tragaba abajo y la comunidad entera
-- se quedaba sin aviso. Tambien salta a quien en ese instante este en el
-- alta o en la confirmacion de su cuenta, que bloquean su propio perfil FOR
-- UPDATE (20261010120000, 20261011120000). Es el costo aceptado.
--
-- Como ultimo recurso, como comunidad_notifica, se traga sus errores (un
-- aviso fallido nunca deshace lo que lo provoco): RAISE WARNING y 0. El
-- bloque de excepcion abre una sola subtransaccion para todos, no una por
-- persona. No se concede a nadie.
-- ---------------------------------------------------------------------------
create or replace function public.comunidad_notifica_varios(
  p_user_ids uuid[], p_tipo text, p_titulo text, p_mensaje text, p_data jsonb
)
returns integer
language plpgsql
volatile security definer
set search_path to ''
as $function$
DECLARE
  v_n INT;
BEGIN
  INSERT INTO public.notifications (user_id, tipo, titulo, mensaje, data, leida, created_at)
  SELECT d.id, p_tipo, p_titulo, p_mensaje, COALESCE(p_data, '{}'::jsonb), false, now()
    FROM (SELECT DISTINCT u.id
            FROM unnest(p_user_ids) AS u(id)
           WHERE u.id IS NOT NULL) d
    JOIN public.profiles pf ON pf.id = d.id
   WHERE pf.is_hidden = false
     FOR KEY SHARE OF pf SKIP LOCKED;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'no se pudo notificar % a % personas: % (%)',
    p_tipo, COALESCE(cardinality(p_user_ids), 0), SQLERRM, SQLSTATE;
  RETURN 0;
END;
$function$;

comment on function public.comunidad_notifica_varios(uuid[], text, text, text, jsonb) is
  'Inserta el mismo aviso para varias personas en un solo INSERT ... SELECT sobre unnest(p_user_ids), con las columnas de comunidad_notifica. Salta NULL, repetidos, perfiles ocultos e ids sin perfil, y devuelve cuantos escribio. Ese mismo INSERT toma los perfiles con FOR KEY SHARE SKIP LOCKED: un perfil bloqueado FOR UPDATE en ese instante (uno que se esta borrando, o el alta y la confirmacion de cuenta, que bloquean el propio perfil) se salta y no recibe aviso, en vez de esperarlo o de abortar con 40P01 al que avisa; es el costo aceptado. Como ultimo recurso se traga sus errores con RAISE WARNING y devuelve 0, en una sola subtransaccion. Tipo comunidad_evento (data: community_id, event_id, accion nuevo, cambio o cancelado). No concedida a nadie.';

revoke all on function public.comunidad_notifica_varios(uuid[], text, text, text, jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3.2 comunidad_ve_eventos: la regla de D3 para ver los eventos de una
-- comunidad, en un solo sitio. Hay sesion, la comunidad esta viva (no oculta
-- ni archivada) y quien pregunta es miembro activo, o la comunidad es publica
-- y no hay bloqueo, en ningun sentido, entre quien pregunta y su dueno.
-- hay_bloqueo_con(NULL) es false: una publica sin dueno la ve toda sesion.
-- La marca oculto_por_moderacion es del evento y la mira cada lectura. No se
-- concede a nadie: la usan las RPC DEFINER de esta seccion.
-- ---------------------------------------------------------------------------
create or replace function public.comunidad_ve_eventos(p_community_id uuid)
returns boolean
language sql
stable security definer
set search_path to ''
as $function$
  select (select auth.uid()) is not null
     and exists (
       select 1
         from public.communities c
        where c.id = p_community_id
          and c.is_hidden = false
          and c.archived_at is null
          and (public.es_miembro_de_comunidad(c.id)
               or (c.es_privada = false and not public.hay_bloqueo_con(c.owner_id)))
     );
$function$;

comment on function public.comunidad_ve_eventos(uuid) is
  'true si quien llama puede ver los eventos de la comunidad (D3): hay sesion, la comunidad esta viva, y es miembro activo o la comunidad es publica sin bloqueo (en cualquier sentido) con su dueno. No mira el hilo de ningun evento ni a quien lo creo. Las lecturas de eventos la piden junto con oculto_por_moderacion = false. No concedida a nadie.';

revoke all on function public.comunidad_ve_eventos(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3.3 crear_evento_comunidad: el mando crea un evento y su hilo, y avisa a
-- los miembros.
--
-- Orden: sesion y datos; cuenta no suspendida; mando; comunidad viva; las
-- validaciones, con el texto recortado ANTES de medirlo (asi gana el mensaje
-- y no el CHECK de la tabla, 23514) y guardado recortado; la llave
-- comunidad:eventos:<comunidad>, que forma en fila a dos creaciones de la
-- misma comunidad para que no lean el mismo conteo; los dos topes; el hilo; el
-- evento; el aviso. El inicio va en el futuro y a lo mas a 365 dias; el fin,
-- si va, despues del inicio y a lo mas 14 dias despues. La foto se valida con
-- la regla de las imagenes del muro (<community_id>/<quien crea>/...).
--
-- Topes por comunidad: eventos_24h creados en 24 h, cancelados incluidos
-- (cancelar no da para crear sin fin), y eventos_proximos sin cancelar que no
-- han terminado (comunidad_evento_fin); uno oculto por moderacion cuenta
-- hasta que termina, aunque nadie lo vea.
--
-- El hilo va directo a community_posts y no por publicar_en_comunidad: no
-- gasta la cuota de publicaciones. El aviso "nuevo" va a los miembros
-- activos, menos quien lo crea y quien tenga bloqueo con quien lo crea (los
-- perfiles ocultos, y el que este bloqueado FOR UPDATE en ese instante, los
-- salta comunidad_notifica_varios), con la fecha en hora de Puebla: UTC-6
-- todo el ano.
-- ---------------------------------------------------------------------------
create or replace function public.crear_evento_comunidad(
  p_community_id    uuid,
  p_titulo          text,
  p_inicia_at       timestamptz,
  p_lugar_nombre    text,
  p_descripcion     text             default '',
  p_termina_at      timestamptz      default null,
  p_lugar_direccion text             default null,
  p_lugar_lat       double precision default null,
  p_lugar_lng       double precision default null,
  p_foto_path       text             default null,
  p_cupo            integer          default null
)
returns jsonb
language plpgsql
volatile security definer
set search_path to 'public'
as $function$
DECLARE
  v_viewer      UUID;
  v_nombre      TEXT;
  v_titulo      TEXT;
  v_descripcion TEXT;
  v_lugar       TEXT;
  v_direccion   TEXT;
  v_n           INT;
  v_post        UUID;
  v_evento      UUID;
BEGIN
  v_viewer := (SELECT auth.uid());
  IF v_viewer IS NULL THEN
    RAISE EXCEPTION 'Necesitas iniciar sesion.' USING ERRCODE = '42501';
  END IF;
  IF p_community_id IS NULL OR p_inicia_at IS NULL THEN
    RAISE EXCEPTION 'Faltan datos.' USING ERRCODE = '22023';
  END IF;
  IF (SELECT vicino_guard.cuenta_suspendida()) THEN
    RAISE EXCEPTION 'Tu cuenta esta suspendida.' USING ERRCODE = '42501';
  END IF;
  IF public.es_moderador_de_comunidad(p_community_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'Solo quien administra la comunidad puede hacer esto.' USING ERRCODE = '42501';
  END IF;

  SELECT c.nombre INTO v_nombre
    FROM public.communities c
   WHERE c.id = p_community_id
     AND c.is_hidden = FALSE
     AND c.archived_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Esa comunidad no esta disponible.' USING ERRCODE = 'P0002';
  END IF;

  -- Recortar antes de medir, y guardar lo recortado.
  v_titulo      := btrim(COALESCE(p_titulo, ''));
  v_descripcion := btrim(COALESCE(p_descripcion, ''));
  v_lugar       := btrim(COALESCE(p_lugar_nombre, ''));
  v_direccion   := NULLIF(btrim(p_lugar_direccion), '');

  IF char_length(v_titulo) NOT BETWEEN 3 AND 120 THEN
    RAISE EXCEPTION 'El titulo debe tener entre 3 y 120 caracteres.' USING ERRCODE = '22023';
  END IF;
  IF char_length(v_descripcion) > 2000 THEN
    RAISE EXCEPTION 'La descripcion no puede pasar de 2000 caracteres.' USING ERRCODE = '22023';
  END IF;
  IF p_inicia_at <= now() THEN
    RAISE EXCEPTION 'El evento debe empezar en el futuro.' USING ERRCODE = '22023';
  END IF;
  IF p_inicia_at > now() + interval '365 days' THEN
    RAISE EXCEPTION 'El evento no puede ser dentro de mas de un ano.' USING ERRCODE = '22023';
  END IF;
  IF p_termina_at IS NOT NULL
     AND (p_termina_at <= p_inicia_at OR p_termina_at > p_inicia_at + interval '14 days') THEN
    RAISE EXCEPTION 'El fin debe ser despues del inicio y a lo mas 14 dias despues.' USING ERRCODE = '22023';
  END IF;
  IF char_length(v_lugar) NOT BETWEEN 3 AND 120 THEN
    RAISE EXCEPTION 'El lugar debe tener entre 3 y 120 caracteres.' USING ERRCODE = '22023';
  END IF;
  IF char_length(v_direccion) > 200 THEN
    RAISE EXCEPTION 'La direccion no puede pasar de 200 caracteres.' USING ERRCODE = '22023';
  END IF;
  -- Las dos o ninguna, en rango; BETWEEN rechaza tambien NaN e infinito.
  IF (p_lugar_lat IS NULL) <> (p_lugar_lng IS NULL)
     OR (p_lugar_lat IS NOT NULL
         AND (p_lugar_lat NOT BETWEEN -90 AND 90 OR p_lugar_lng NOT BETWEEN -180 AND 180)) THEN
    RAISE EXCEPTION 'Ubicacion invalida.' USING ERRCODE = '22023';
  END IF;
  IF p_foto_path IS NOT NULL
     AND public.community_post_imagenes_validas(ARRAY[p_foto_path], v_viewer, p_community_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'Foto invalida.' USING ERRCODE = '22023';
  END IF;
  IF p_cupo IS NOT NULL AND p_cupo NOT BETWEEN 1 AND 100000 THEN
    RAISE EXCEPTION 'El cupo va de 1 a 100000.' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('comunidad:eventos:' || p_community_id::text, 0));

  -- Creados en 24 h, cancelados incluidos.
  SELECT count(*) INTO v_n
    FROM public.community_events e
   WHERE e.community_id = p_community_id
     AND e.created_at > now() - interval '24 hours';
  IF v_n >= public.comunidades_limite('eventos_24h') THEN
    RAISE EXCEPTION 'Esta comunidad ya creo % eventos hoy. Intentalo manana.',
                    public.comunidades_limite('eventos_24h')
      USING ERRCODE = '23514';
  END IF;

  -- Proximos: sin cancelar y sin terminar, ocultos incluidos.
  SELECT count(*) INTO v_n
    FROM public.community_events e
   WHERE e.community_id = p_community_id
     AND e.cancelado_at IS NULL
     AND public.comunidad_evento_fin(e.inicia_at, e.termina_at) >= now();
  IF v_n >= public.comunidades_limite('eventos_proximos') THEN
    RAISE EXCEPTION 'Ya hay % eventos proximos en esta comunidad.',
                    public.comunidades_limite('eventos_proximos')
      USING ERRCODE = '23514';
  END IF;

  -- El hilo, directo y sin cuota; despues el evento, ligado a el.
  INSERT INTO public.community_posts (community_id, author_id, cuerpo)
  VALUES (p_community_id, v_viewer, v_titulo)
  RETURNING id INTO v_post;

  INSERT INTO public.community_events
         (community_id, creado_por, post_id, titulo, descripcion, inicia_at, termina_at,
          lugar_nombre, lugar_direccion, lugar_lat, lugar_lng, foto_path, cupo)
  VALUES (p_community_id, v_viewer, v_post, v_titulo, v_descripcion, p_inicia_at, p_termina_at,
          v_lugar, v_direccion, p_lugar_lat, p_lugar_lng, p_foto_path, p_cupo)
  RETURNING id INTO v_evento;

  -- Aviso a los miembros activos, menos quien lo crea y quien tenga bloqueo
  -- con quien lo crea.
  PERFORM public.comunidad_notifica_varios(
    ARRAY(SELECT m.user_id
            FROM public.community_members m
           WHERE m.community_id = p_community_id
             AND m.left_at IS NULL
             AND m.user_id <> v_viewer
             AND NOT (m.user_id = ANY ((SELECT vicino_guard.bloqueados_conmigo())::uuid[]))),
    'comunidad_evento',
    'Evento nuevo en ' || v_nombre,
    v_titulo || ': '
      || to_char(p_inicia_at AT TIME ZONE INTERVAL '-06:00', 'DD/MM/YYYY, FMHH12:MI a.m.')
      || ' en ' || v_lugar,
    jsonb_build_object('community_id', p_community_id, 'event_id', v_evento, 'accion', 'nuevo'));

  RETURN jsonb_build_object('event_id', v_evento, 'post_id', v_post);
END;
$function$;

comment on function public.crear_evento_comunidad(uuid, text, timestamptz, text, text, timestamptz, text, double precision, double precision, text, integer) is
  'El mando (owner o moderador) crea un evento y recibe {event_id, post_id}. Exige sesion, cuenta no suspendida, mando y comunidad viva. Recorta titulo, descripcion, lugar y direccion antes de validarlos y los guarda recortados (direccion en blanco = NULL): titulo y lugar de 3 a 120, descripcion hasta 2000, direccion hasta 200, inicio futuro y a lo mas a 365 dias, fin opcional despues del inicio y a lo mas 14 dias despues, coordenadas las dos o ninguna y en rango, foto bajo <community_id>/<quien crea>/ (community_post_imagenes_validas) y cupo de 1 a 100000. Con la llave comunidad:eventos:<comunidad>, topes eventos_24h (creados en 24 h, cancelados incluidos) y eventos_proximos (sin cancelar ni terminar; los ocultos por moderacion cuentan). Inserta el hilo (publicacion de quien crea, cuerpo = titulo, sin imagenes, sin cuota) y el evento, y avisa "nuevo" (comunidad_evento) a los miembros activos menos quien lo crea y quien tenga bloqueo con quien lo crea.';

revoke all on function public.crear_evento_comunidad(uuid, text, timestamptz, text, text, timestamptz, text, double precision, double precision, text, integer) from public, anon, authenticated;
grant execute on function public.crear_evento_comunidad(uuid, text, timestamptz, text, text, timestamptz, text, double precision, double precision, text, integer) to authenticated;

-- ---------------------------------------------------------------------------
-- 3.4 alternar_asistencia_evento: "Asistire" con el estado deseado, asi un
-- doble toque no desmarca. Devuelve {asistire, asistentes_count}.
--
-- Toma la llave comunidad:membresia:<usuario> y despues la fila del evento
-- con FOR UPDATE, el mismo orden que salir de la comunidad: una salida y un
-- "Asistire" de la misma persona se forman, y no queda la asistencia de quien
-- acaba de salir. Dos personas por el ultimo lugar se forman en la fila del
-- evento.
--
-- Un evento que no existe, que la persona no puede ver (comunidad_ve_eventos)
-- u oculto por moderacion da el mismo error, para ir y para dejar de ir, antes
-- de cualquier otra revision. Con p_asistir = true: cuenta suspendida,
-- cancelado, terminado (comunidad_evento_fin), no miembro y sin cupo dan su
-- mensaje, en ese orden; si ya va, no hace nada, aunque el cupo este lleno.
-- Con false: borra la asistencia si existe, aunque el evento este cancelado o
-- haya terminado. El contador lo mueve el trigger evento_cuenta_asistentes.
-- ---------------------------------------------------------------------------
create or replace function public.alternar_asistencia_evento(p_event_id uuid, p_asistir boolean)
returns jsonb
language plpgsql
volatile security definer
set search_path to 'public'
as $function$
DECLARE
  v_viewer    UUID;
  v_comunidad UUID;
  v_inicia    TIMESTAMPTZ;
  v_termina   TIMESTAMPTZ;
  v_cupo      INT;
  v_cuenta    INT;
  v_cancelado TIMESTAMPTZ;
  v_oculto    BOOLEAN;
BEGIN
  v_viewer := (SELECT auth.uid());
  IF v_viewer IS NULL THEN
    RAISE EXCEPTION 'Necesitas iniciar sesion.' USING ERRCODE = '42501';
  END IF;
  IF p_asistir IS NULL THEN
    RAISE EXCEPTION 'Faltan datos.' USING ERRCODE = '22023';
  END IF;

  -- Primero la llave de membresia de quien marca, despues la fila del evento.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('comunidad:membresia:' || v_viewer::text, 0));

  SELECT e.community_id, e.inicia_at, e.termina_at, e.cupo, e.asistentes_count,
         e.cancelado_at, e.oculto_por_moderacion
    INTO v_comunidad, v_inicia, v_termina, v_cupo, v_cuenta, v_cancelado, v_oculto
    FROM public.community_events e
   WHERE e.id = p_event_id
     FOR UPDATE;
  IF NOT FOUND OR v_oculto OR NOT public.comunidad_ve_eventos(v_comunidad) THEN
    RAISE EXCEPTION 'Ese evento no esta disponible.' USING ERRCODE = 'P0002';
  END IF;

  IF p_asistir THEN
    IF (SELECT vicino_guard.cuenta_suspendida()) THEN
      RAISE EXCEPTION 'Tu cuenta esta suspendida.' USING ERRCODE = '42501';
    END IF;
    IF v_cancelado IS NOT NULL THEN
      RAISE EXCEPTION 'Ese evento esta cancelado.' USING ERRCODE = '22023';
    END IF;
    IF public.comunidad_evento_fin(v_inicia, v_termina) < now() THEN
      RAISE EXCEPTION 'Ese evento ya paso.' USING ERRCODE = '22023';
    END IF;
    IF NOT public.es_miembro_de_comunidad(v_comunidad) THEN
      RAISE EXCEPTION 'Unete a la comunidad para asistir.' USING ERRCODE = '42501';
    END IF;
    -- Si ya va, nada: ni el cupo lleno lo saca.
    IF NOT EXISTS (SELECT 1
                     FROM public.community_event_rsvps r
                    WHERE r.event_id = p_event_id
                      AND r.user_id  = v_viewer) THEN
      IF v_cupo IS NOT NULL AND v_cuenta >= v_cupo THEN
        RAISE EXCEPTION 'Ya no hay lugares para este evento.' USING ERRCODE = '23514';
      END IF;
      INSERT INTO public.community_event_rsvps (event_id, user_id)
      VALUES (p_event_id, v_viewer);
    END IF;
  ELSE
    DELETE FROM public.community_event_rsvps r
     WHERE r.event_id = p_event_id
       AND r.user_id  = v_viewer;
  END IF;

  -- El trigger ya movio el contador; la fila sigue bloqueada por esta transaccion.
  SELECT e.asistentes_count INTO v_cuenta
    FROM public.community_events e
   WHERE e.id = p_event_id;

  RETURN jsonb_build_object('asistire', p_asistir, 'asistentes_count', v_cuenta);
END;
$function$;

comment on function public.alternar_asistencia_evento(uuid, boolean) is
  'Marca (true) o quita (false) "Asistire" y devuelve {asistire, asistentes_count}. Toma la llave comunidad:membresia:<usuario> y despues la fila del evento FOR UPDATE, el orden de salir de la comunidad. Un evento inexistente, que la persona no ve (comunidad_ve_eventos) u oculto por moderacion da "Ese evento no esta disponible." (P0002) para true y false, antes de lo demas. Con true: cuenta suspendida, cancelado, terminado, no miembro y sin cupo dan su mensaje; si ya va, no hace nada. Con false borra la asistencia si existe, aunque el evento este cancelado o haya terminado. El contador lo mueve evento_cuenta_asistentes.';

revoke all on function public.alternar_asistencia_evento(uuid, boolean) from public, anon, authenticated;
grant execute on function public.alternar_asistencia_evento(uuid, boolean) to authenticated;

-- ---------------------------------------------------------------------------
-- 3.5 eventos_de_comunidad: la lista de eventos de una comunidad. Con
-- p_pasados false (o NULL), los que no han terminado, cancelados incluidos,
-- por inicio ascendente; con true, los terminados, del mas reciente al mas
-- viejo. Limite de 1 a 50 (30 por omision). Cero filas si quien pregunta no
-- ve la comunidad. Como todas las filas son de p_community_id,
-- comunidad_ve_eventos se pregunta una sola vez. yo_asisto dice si quien
-- pregunta marco "Asistire".
-- ---------------------------------------------------------------------------
create or replace function public.eventos_de_comunidad(
  p_community_id uuid,
  p_pasados      boolean default false,
  p_limite       integer default 30
)
returns table (
  id               uuid,
  community_id     uuid,
  titulo           text,
  descripcion      text,
  inicia_at        timestamptz,
  termina_at       timestamptz,
  lugar_nombre     text,
  lugar_direccion  text,
  lugar_lat        double precision,
  lugar_lng        double precision,
  foto_path        text,
  cupo             integer,
  asistentes_count integer,
  cancelado_at     timestamptz,
  post_id          uuid,
  yo_asisto        boolean
)
language sql
stable security definer
set search_path to 'public'
as $function$
  select e.id, e.community_id, e.titulo, e.descripcion, e.inicia_at, e.termina_at,
         e.lugar_nombre, e.lugar_direccion, e.lugar_lat, e.lugar_lng, e.foto_path, e.cupo,
         e.asistentes_count, e.cancelado_at, e.post_id,
         exists (select 1
                   from public.community_event_rsvps r
                  where r.event_id = e.id
                    and r.user_id  = (select auth.uid()))
    from public.community_events e
   where e.community_id = p_community_id
     and e.oculto_por_moderacion = false
     and public.comunidad_ve_eventos(p_community_id)
     and (public.comunidad_evento_fin(e.inicia_at, e.termina_at) < now()) = coalesce(p_pasados, false)
   order by case when coalesce(p_pasados, false) then null else e.inicia_at end asc,
            case when coalesce(p_pasados, false) then e.inicia_at end desc,
            e.id
   limit least(greatest(coalesce(p_limite, 30), 1), 50);
$function$;

comment on function public.eventos_de_comunidad(uuid, boolean, integer) is
  'Eventos de una comunidad para quien la puede ver (comunidad_ve_eventos), sin los ocultos por moderacion, tampoco para el mando. p_pasados false: los que no han terminado, cancelados incluidos, por inicio ascendente; true: los terminados, del mas reciente al mas viejo. Limite de 1 a 50. Columnas de evento con yo_asisto.';

revoke all on function public.eventos_de_comunidad(uuid, boolean, integer) from public, anon, authenticated;
grant execute on function public.eventos_de_comunidad(uuid, boolean, integer) to authenticated;

-- ---------------------------------------------------------------------------
-- 3.6 detalle_evento: un evento con su comunidad, para la pagina del evento y
-- para el calendario (.ics). Un cancelado sale con cancelado_at. Cero filas si
-- no existe, si quien pregunta no lo ve o si esta oculto por moderacion.
-- ---------------------------------------------------------------------------
create or replace function public.detalle_evento(p_event_id uuid)
returns table (
  id               uuid,
  community_id     uuid,
  titulo           text,
  descripcion      text,
  inicia_at        timestamptz,
  termina_at       timestamptz,
  lugar_nombre     text,
  lugar_direccion  text,
  lugar_lat        double precision,
  lugar_lng        double precision,
  foto_path        text,
  cupo             integer,
  asistentes_count integer,
  cancelado_at     timestamptz,
  post_id          uuid,
  yo_asisto        boolean,
  community_nombre text,
  es_privada       boolean,
  soy_miembro      boolean,
  soy_mando        boolean
)
language sql
stable security definer
set search_path to 'public'
as $function$
  select e.id, e.community_id, e.titulo, e.descripcion, e.inicia_at, e.termina_at,
         e.lugar_nombre, e.lugar_direccion, e.lugar_lat, e.lugar_lng, e.foto_path, e.cupo,
         e.asistentes_count, e.cancelado_at, e.post_id,
         exists (select 1
                   from public.community_event_rsvps r
                  where r.event_id = e.id
                    and r.user_id  = (select auth.uid())),
         c.nombre, c.es_privada,
         public.es_miembro_de_comunidad(e.community_id),
         public.es_moderador_de_comunidad(e.community_id)
    from public.community_events e
    join public.communities c on c.id = e.community_id
   where e.id = p_event_id
     and e.oculto_por_moderacion = false
     and public.comunidad_ve_eventos(e.community_id);
$function$;

comment on function public.detalle_evento(uuid) is
  'Un evento con las columnas de evento mas community_nombre, es_privada, soy_miembro y soy_mando (owner o moderador), para su pagina y su .ics. Un cancelado sale con cancelado_at. Cero filas si no existe, si quien pregunta no lo ve (comunidad_ve_eventos) o si esta oculto por moderacion, tambien para el mando.';

revoke all on function public.detalle_evento(uuid) from public, anon, authenticated;
grant execute on function public.detalle_evento(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 3.7 eventos_de_publicaciones: los eventos cuyos hilos estan entre las
-- primeras 50 publicaciones de p_post_ids, para pintar la tarjeta del evento
-- en el muro. Cada fila pasa el filtro de lectura con su propia comunidad.
-- Un id repetido no repite el evento.
-- ---------------------------------------------------------------------------
create or replace function public.eventos_de_publicaciones(p_post_ids uuid[])
returns table (
  id               uuid,
  community_id     uuid,
  titulo           text,
  descripcion      text,
  inicia_at        timestamptz,
  termina_at       timestamptz,
  lugar_nombre     text,
  lugar_direccion  text,
  lugar_lat        double precision,
  lugar_lng        double precision,
  foto_path        text,
  cupo             integer,
  asistentes_count integer,
  cancelado_at     timestamptz,
  post_id          uuid,
  yo_asisto        boolean
)
language sql
stable security definer
set search_path to 'public'
as $function$
  select e.id, e.community_id, e.titulo, e.descripcion, e.inicia_at, e.termina_at,
         e.lugar_nombre, e.lugar_direccion, e.lugar_lat, e.lugar_lng, e.foto_path, e.cupo,
         e.asistentes_count, e.cancelado_at, e.post_id,
         exists (select 1
                   from public.community_event_rsvps r
                  where r.event_id = e.id
                    and r.user_id  = (select auth.uid()))
    from public.community_events e
   where e.post_id = any (array(select x.id
                                  from unnest(p_post_ids) with ordinality as x(id, n)
                                 where x.n <= 50))
     and e.oculto_por_moderacion = false
     and public.comunidad_ve_eventos(e.community_id)
   order by e.inicia_at, e.id;
$function$;

comment on function public.eventos_de_publicaciones(uuid[]) is
  'Los eventos ligados a las primeras 50 publicaciones de p_post_ids que quien pregunta puede ver (comunidad_ve_eventos de la comunidad de cada evento), sin los ocultos por moderacion. Columnas de evento con yo_asisto.';

revoke all on function public.eventos_de_publicaciones(uuid[]) from public, anon, authenticated;
grant execute on function public.eventos_de_publicaciones(uuid[]) to authenticated;

-- ---------------------------------------------------------------------------
-- 3.8 asistentes_de_evento: quienes marcaron "Asistire", solo para el mando
-- (D3: los demas ven el conteo y si ellos mismos van). Sin perfiles ocultos,
-- con el nombre visible (profile_public_name), por orden de llegada. Pagina
-- con p_desde: el created_at de la ultima fila de la pagina anterior. Limite
-- de 1 a 100. Un evento que no existe, que el mando no ve o que esta oculto
-- por moderacion da "Ese evento no esta disponible.".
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

-- ---------------------------------------------------------------------------
-- 3.9 editar_evento_comunidad: el mando corrige un evento y recibe
-- {aviso_cambio, post_id}. Reemplaza todo, como el formulario: lo que no se
-- manda queda vacio (fin, direccion, coordenadas, foto y cupo en NULL).
--
-- Orden: sesion; cuenta no suspendida; datos; el evento existe (se lee su
-- comunidad sin bloquear); la llave comunidad:mando:<comunidad>; mando;
-- comunidad viva; la publicacion del hilo, si cambia el titulo; la fila del
-- evento con FOR UPDATE; ni cancelado ni terminado (comunidad_evento_fin); las
-- validaciones; el aviso; el hilo; el evento, que se escribe una sola vez.
--
-- LA LLAVE DE MANDO VA SIEMPRE y antes de la fila del evento: la salida de la
-- duena (alternar_membresia_comunidad) escribe communities antes de soltar
-- sus asistencias, y solo esa llave forma en fila a las dos. Tambien forma a
-- dos ediciones del mismo evento: con la llave tomada, nadie mas le cambia el
-- titulo ni le pone hilo. No toma comunidad:eventos:<comunidad>: editar no
-- cambia cuantos eventos hay.
--
-- LAS VALIDACIONES son las de crear_evento_comunidad, con el texto recortado
-- antes de medirlo y guardado recortado, salvo dos: el inicio solo tiene que
-- ser futuro si cambia (un evento en curso se corrige sin moverlo), y la foto
-- solo se valida si cambia (la que subio otro moderador se queda; una nueva
-- va bajo <community_id>/<quien edita>/). El cupo no baja de
-- asistentes_count, que se lee con la fila del evento ya bloqueada.
--
-- EL HILO. Si cambia el titulo, se reescribe el cuerpo de la publicacion del
-- hilo (su autor no cambia). Esa publicacion se lee sin bloquear y se bloquea
-- FOR NO KEY UPDATE antes que el evento, el orden de borrarla u ocultarla
-- (publicacion, evento, communities); con el evento ya bloqueado se vuelve a
-- mirar post_id. Si el evento no tiene hilo (lo borraron, aunque haya sido en
-- medio), editar abre uno nuevo, de quien edita y con el titulo, igual que
-- crear (directo y sin cuota), y lo liga; va despues de la fila del evento
-- porque el alta de la publicacion bloquea communities (publicacion_cuenta).
-- Un evento oculto por moderacion no estrena hilo: seguiria oculto y el hilo
-- saldria solo en el muro. Reescribir el cuerpo no toca communities
-- (publicacion_cuenta solo mira altas, bajas e is_hidden).
-- Un hilo oculto por moderacion no se reescribe: reports no guarda copia del
-- contenido (20260429120000) y la moderacion revisa la publicacion viva, asi
-- que reescribirla borraria la evidencia. is_hidden se lee con la publicacion
-- ya bloqueada, y la moderacion no lo cambia sin ese bloqueo. Costo aceptado:
-- si la moderacion la restaura, el hilo muestra el titulo que tenia al
-- ocultarse, el que se reviso, hasta el siguiente cambio de titulo.
--
-- EL AVISO "cambio" va a quien marco "Asistire", menos quien edita y quien
-- tenga bloqueo con quien edita (los perfiles ocultos, y el bloqueado en ese
-- instante, los salta comunidad_notifica_varios), cuando cambia el inicio, el
-- fin o algo del lugar (nombre, direccion o coordenadas), el evento no esta
-- oculto por moderacion y ultimo_aviso_cambio_at es NULL o tiene mas de
-- aviso_cambio_minutos. ultimo_aviso_cambio_at se mueve solo si salio al
-- menos un aviso, porque es la hora del ultimo aviso: asi quien marque
-- "Asistire" despues de un cambio que no aviso a nadie si se entera del
-- siguiente, y sigue saliendo a lo mas un aviso por hora por evento (D8).
-- aviso_cambio dice si salio. El aviso se decide antes de escribir el evento,
-- y ultimo_aviso_cambio_at va en esa misma y unica escritura de su fila: una
-- segunda volveria a correr todas sus FK con la fila ya tomada (ORDEN DE
-- LLAVES Y FILAS, en la cabecera).
-- ---------------------------------------------------------------------------
create or replace function public.editar_evento_comunidad(
  p_event_id        uuid,
  p_titulo          text,
  p_inicia_at       timestamptz,
  p_lugar_nombre    text,
  p_descripcion     text             default '',
  p_termina_at      timestamptz      default null,
  p_lugar_direccion text             default null,
  p_lugar_lat       double precision default null,
  p_lugar_lng       double precision default null,
  p_foto_path       text             default null,
  p_cupo            integer          default null
)
returns jsonb
language plpgsql
volatile security definer
set search_path to ''
as $function$
DECLARE
  v_viewer       UUID;
  v_comunidad    UUID;
  v_nombre       TEXT;
  v_titulo       TEXT;
  v_descripcion  TEXT;
  v_lugar        TEXT;
  v_direccion    TEXT;
  v_hilo_leido   UUID;
  v_titulo_leido TEXT;
  v_hilo_oculto  BOOLEAN;
  v_evento       public.community_events%ROWTYPE;
  v_post         UUID;
  v_avisos       INT := 0;
BEGIN
  v_viewer := (SELECT auth.uid());
  IF v_viewer IS NULL THEN
    RAISE EXCEPTION 'Necesitas iniciar sesion.' USING ERRCODE = '42501';
  END IF;
  IF (SELECT vicino_guard.cuenta_suspendida()) THEN
    RAISE EXCEPTION 'Tu cuenta esta suspendida.' USING ERRCODE = '42501';
  END IF;
  IF p_event_id IS NULL OR p_inicia_at IS NULL THEN
    RAISE EXCEPTION 'Faltan datos.' USING ERRCODE = '22023';
  END IF;

  -- La comunidad del evento, sin bloquear nada todavia.
  SELECT e.community_id INTO v_comunidad
    FROM public.community_events e
   WHERE e.id = p_event_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ese evento no esta disponible.' USING ERRCODE = 'P0002';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('comunidad:mando:' || v_comunidad::text, 0));

  IF public.es_moderador_de_comunidad(v_comunidad) IS NOT TRUE THEN
    RAISE EXCEPTION 'Solo quien administra la comunidad puede hacer esto.' USING ERRCODE = '42501';
  END IF;

  SELECT c.nombre INTO v_nombre
    FROM public.communities c
   WHERE c.id = v_comunidad
     AND c.is_hidden = FALSE
     AND c.archived_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Esa comunidad no esta disponible.' USING ERRCODE = 'P0002';
  END IF;

  -- Recortar antes de medir, y guardar lo recortado.
  v_titulo      := btrim(COALESCE(p_titulo, ''));
  v_descripcion := btrim(COALESCE(p_descripcion, ''));
  v_lugar       := btrim(COALESCE(p_lugar_nombre, ''));
  v_direccion   := NULLIF(btrim(p_lugar_direccion), '');

  -- Si cambia el titulo, primero la publicacion del hilo y despues el evento.
  -- is_hidden se lee con la publicacion ya bloqueada: la moderacion no lo
  -- puede cambiar hasta el final de esta transaccion.
  SELECT e.post_id, e.titulo INTO v_hilo_leido, v_titulo_leido
    FROM public.community_events e
   WHERE e.id = p_event_id;
  IF v_hilo_leido IS NOT NULL AND v_titulo IS DISTINCT FROM v_titulo_leido THEN
    SELECT p.is_hidden INTO v_hilo_oculto
      FROM public.community_posts p
     WHERE p.id = v_hilo_leido
       FOR NO KEY UPDATE;
  END IF;

  SELECT e.* INTO v_evento
    FROM public.community_events e
   WHERE e.id = p_event_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ese evento no esta disponible.' USING ERRCODE = 'P0002';
  END IF;
  IF v_evento.cancelado_at IS NOT NULL THEN
    RAISE EXCEPTION 'Ese evento esta cancelado.' USING ERRCODE = '22023';
  END IF;
  IF public.comunidad_evento_fin(v_evento.inicia_at, v_evento.termina_at) < now() THEN
    RAISE EXCEPTION 'Ese evento ya paso.' USING ERRCODE = '22023';
  END IF;

  IF char_length(v_titulo) NOT BETWEEN 3 AND 120 THEN
    RAISE EXCEPTION 'El titulo debe tener entre 3 y 120 caracteres.' USING ERRCODE = '22023';
  END IF;
  IF char_length(v_descripcion) > 2000 THEN
    RAISE EXCEPTION 'La descripcion no puede pasar de 2000 caracteres.' USING ERRCODE = '22023';
  END IF;
  -- El inicio solo tiene que ser futuro si cambia: uno en curso se corrige sin moverlo.
  IF p_inicia_at IS DISTINCT FROM v_evento.inicia_at AND p_inicia_at <= now() THEN
    RAISE EXCEPTION 'El evento debe empezar en el futuro.' USING ERRCODE = '22023';
  END IF;
  IF p_inicia_at > now() + interval '365 days' THEN
    RAISE EXCEPTION 'El evento no puede ser dentro de mas de un ano.' USING ERRCODE = '22023';
  END IF;
  IF p_termina_at IS NOT NULL
     AND (p_termina_at <= p_inicia_at OR p_termina_at > p_inicia_at + interval '14 days') THEN
    RAISE EXCEPTION 'El fin debe ser despues del inicio y a lo mas 14 dias despues.' USING ERRCODE = '22023';
  END IF;
  IF char_length(v_lugar) NOT BETWEEN 3 AND 120 THEN
    RAISE EXCEPTION 'El lugar debe tener entre 3 y 120 caracteres.' USING ERRCODE = '22023';
  END IF;
  IF char_length(v_direccion) > 200 THEN
    RAISE EXCEPTION 'La direccion no puede pasar de 200 caracteres.' USING ERRCODE = '22023';
  END IF;
  -- Las dos o ninguna, en rango; BETWEEN rechaza tambien NaN e infinito.
  IF (p_lugar_lat IS NULL) <> (p_lugar_lng IS NULL)
     OR (p_lugar_lat IS NOT NULL
         AND (p_lugar_lat NOT BETWEEN -90 AND 90 OR p_lugar_lng NOT BETWEEN -180 AND 180)) THEN
    RAISE EXCEPTION 'Ubicacion invalida.' USING ERRCODE = '22023';
  END IF;
  -- La foto solo se valida si cambia: la que subio otro moderador se queda.
  IF p_foto_path IS NOT NULL
     AND p_foto_path IS DISTINCT FROM v_evento.foto_path
     AND public.community_post_imagenes_validas(ARRAY[p_foto_path], v_viewer, v_comunidad) IS NOT TRUE THEN
    RAISE EXCEPTION 'Foto invalida.' USING ERRCODE = '22023';
  END IF;
  IF p_cupo IS NOT NULL AND p_cupo NOT BETWEEN 1 AND 100000 THEN
    RAISE EXCEPTION 'El cupo va de 1 a 100000.' USING ERRCODE = '22023';
  END IF;
  IF p_cupo IS NOT NULL AND p_cupo < v_evento.asistentes_count THEN
    RAISE EXCEPTION 'Ya van % personas: el cupo no puede ser menor.', v_evento.asistentes_count
      USING ERRCODE = '22023';
  END IF;

  -- El aviso, antes de escribir el evento para que su hora vaya en esa misma
  -- escritura: cambio la fecha, la hora o el lugar, el evento se ve y paso la
  -- hora desde el ultimo.
  IF NOT v_evento.oculto_por_moderacion
     AND (p_inicia_at  IS DISTINCT FROM v_evento.inicia_at
       OR p_termina_at IS DISTINCT FROM v_evento.termina_at
       OR v_lugar      IS DISTINCT FROM v_evento.lugar_nombre
       OR v_direccion  IS DISTINCT FROM v_evento.lugar_direccion
       OR p_lugar_lat  IS DISTINCT FROM v_evento.lugar_lat
       OR p_lugar_lng  IS DISTINCT FROM v_evento.lugar_lng)
     AND (v_evento.ultimo_aviso_cambio_at IS NULL
       OR v_evento.ultimo_aviso_cambio_at
          < now() - public.comunidades_limite('aviso_cambio_minutos') * interval '1 minute') THEN
    v_avisos := public.comunidad_notifica_varios(
      ARRAY(SELECT r.user_id
              FROM public.community_event_rsvps r
             WHERE r.event_id = p_event_id
               AND r.user_id <> v_viewer
               AND NOT (r.user_id = ANY ((SELECT vicino_guard.bloqueados_conmigo())::uuid[]))),
      'comunidad_evento',
      'Cambio en un evento de ' || v_nombre,
      v_titulo || ': ahora es el '
        || to_char(p_inicia_at AT TIME ZONE INTERVAL '-06:00', 'DD/MM/YYYY, FMHH12:MI a.m.')
        || ' en ' || v_lugar,
      jsonb_build_object('community_id', v_comunidad, 'event_id', p_event_id, 'accion', 'cambio'));
  END IF;

  -- El hilo. Sin hilo, uno nuevo, salvo oculto por moderacion; si sigue el
  -- que se bloqueo arriba y la moderacion no lo oculto, el titulo nuevo. Con
  -- la llave tomada, post_id solo pudo pasar a NULL desde que se leyo.
  v_post := v_evento.post_id;
  IF v_post IS NULL THEN
    IF NOT v_evento.oculto_por_moderacion THEN
      INSERT INTO public.community_posts (community_id, author_id, cuerpo)
      VALUES (v_comunidad, v_viewer, v_titulo)
      RETURNING id INTO v_post;
    END IF;
  ELSIF v_post = v_hilo_leido AND v_titulo IS DISTINCT FROM v_titulo_leido
        AND v_hilo_oculto IS FALSE THEN
    UPDATE public.community_posts p
       SET cuerpo = v_titulo
     WHERE p.id = v_post;
  END IF;

  -- Una sola escritura: otra repetiria las FK (RI_FKey_fk_upd_check_required).
  UPDATE public.community_events e
     SET titulo                 = v_titulo,
         descripcion            = v_descripcion,
         inicia_at              = p_inicia_at,
         termina_at             = p_termina_at,
         lugar_nombre           = v_lugar,
         lugar_direccion        = v_direccion,
         lugar_lat              = p_lugar_lat,
         lugar_lng              = p_lugar_lng,
         foto_path              = p_foto_path,
         cupo                   = p_cupo,
         post_id                = v_post,
         -- La hora del ultimo aviso que salio.
         ultimo_aviso_cambio_at = CASE WHEN v_avisos > 0 THEN now()
                                       ELSE e.ultimo_aviso_cambio_at END,
         updated_at             = now()
   WHERE e.id = p_event_id;

  RETURN jsonb_build_object('aviso_cambio', v_avisos > 0, 'post_id', v_post);
END;
$function$;

comment on function public.editar_evento_comunidad(uuid, text, timestamptz, text, text, timestamptz, text, double precision, double precision, text, integer) is
  'El mando (owner o moderador) corrige un evento y recibe {aviso_cambio, post_id}. Reemplaza todo: lo que no se manda queda vacio. Exige sesion, cuenta no suspendida, el evento (P0002 si no existe), mando y comunidad viva. Toma la llave comunidad:mando:<comunidad> antes de la fila del evento (FOR UPDATE) y, si cambia el titulo, bloquea antes la publicacion del hilo (FOR NO KEY UPDATE); no toma comunidad:eventos:<comunidad>. No edita un evento cancelado ni uno terminado. Valida como crear_evento_comunidad, con el texto recortado, salvo que el inicio solo tiene que ser futuro si cambia y la foto solo se valida si cambia; el cupo no baja de asistentes_count. Si cambia el titulo reescribe el cuerpo del hilo, salvo con el hilo oculto por moderacion (is_hidden, leido con la publicacion bloqueada): queda lo que reviso la moderacion, porque reports no guarda copia; si lo restaura, el hilo muestra el titulo de cuando se oculto hasta el siguiente cambio de titulo. Si el evento se quedo sin hilo abre uno nuevo de quien edita (directo, sin cuota), salvo con el evento oculto por moderacion. Avisa "cambio" (comunidad_evento) a quien asiste, menos quien edita y quien tenga bloqueo con quien edita, si cambio el inicio, el fin o el lugar, el evento no esta oculto y ultimo_aviso_cambio_at es NULL o tiene mas de aviso_cambio_minutos; lo mueve solo si salio algun aviso. aviso_cambio dice si salio. Escribe la fila del evento una sola vez, con ultimo_aviso_cambio_at en esa misma escritura: una segunda volveria a correr todas sus FK (RI_FKey_fk_upd_check_required) con la fila ya tomada.';

revoke all on function public.editar_evento_comunidad(uuid, text, timestamptz, text, text, timestamptz, text, double precision, double precision, text, integer) from public, anon, authenticated;
grant execute on function public.editar_evento_comunidad(uuid, text, timestamptz, text, text, timestamptz, text, double precision, double precision, text, integer) to authenticated;

-- ---------------------------------------------------------------------------
-- 3.10 cancelar_evento_comunidad: el mando, o un admin o moderador de VICINO
-- (has_role), cancela un evento y recibe {cancelado: true}.
--
-- Orden: sesion; cuenta no suspendida; datos; el evento existe (se lee su
-- comunidad sin bloquear); la llave comunidad:mando:<comunidad>, siempre y
-- tambien para el admin, por lo mismo que en editar; mando, admin o
-- moderador de VICINO; la fila del evento con FOR UPDATE. Si ya estaba
-- cancelado devuelve lo mismo, sin otro aviso y sin mover cancelado_at. Si
-- no, escribe la fila del evento una sola vez, como editar (cabecera).
--
-- Cancela con la comunidad en cualquier estado, y tambien un evento oculto
-- por moderacion o ya terminado: es como se cierra un evento, tambien uno
-- cuyo hilo oculto ya se borro (la marca ya no se puede quitar). Cancelar uno
-- terminado corrige el registro: los numeros del mando (Tarea 8) dejan fuera
-- los cancelados. No escribe publicaciones ni communities, y no toma
-- comunidad:eventos:<comunidad>: si cancela mientras alguien crea, la
-- creacion a lo mas no ve el lugar de "proximos" que se libera, y ningun tope
-- se pasa por eso.
--
-- EL AVISO "cancelado" va a quien marco "Asistire", menos quien cancela y
-- quien tenga bloqueo con quien cancela, solo si el evento se ve (comunidad
-- viva, evento no oculto por moderacion) y no ha terminado
-- (comunidad_evento_fin >= now()), con el titulo y la fecha del evento. Uno
-- terminado se cancela sin aviso: sus asistencias sobreviven a la salida y al
-- veto (1.13), y el aviso le llevaria el titulo a ex miembros y vetados. Las
-- asistencias se quedan: dejar de ir se puede, y alternar_asistencia_evento
-- ya no deja marcar "Asistire" en un cancelado.
-- ---------------------------------------------------------------------------
create or replace function public.cancelar_evento_comunidad(p_event_id uuid)
returns jsonb
language plpgsql
volatile security definer
set search_path to ''
as $function$
DECLARE
  v_viewer    UUID;
  v_comunidad UUID;
  v_evento    public.community_events%ROWTYPE;
  v_nombre    TEXT;
BEGIN
  v_viewer := (SELECT auth.uid());
  IF v_viewer IS NULL THEN
    RAISE EXCEPTION 'Necesitas iniciar sesion.' USING ERRCODE = '42501';
  END IF;
  IF (SELECT vicino_guard.cuenta_suspendida()) THEN
    RAISE EXCEPTION 'Tu cuenta esta suspendida.' USING ERRCODE = '42501';
  END IF;
  IF p_event_id IS NULL THEN
    RAISE EXCEPTION 'Faltan datos.' USING ERRCODE = '22023';
  END IF;

  -- La comunidad del evento, sin bloquear nada todavia.
  SELECT e.community_id INTO v_comunidad
    FROM public.community_events e
   WHERE e.id = p_event_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ese evento no esta disponible.' USING ERRCODE = 'P0002';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('comunidad:mando:' || v_comunidad::text, 0));

  IF public.es_moderador_de_comunidad(v_comunidad) IS NOT TRUE
     AND public.has_role(v_viewer, 'admin'::public.app_role) IS NOT TRUE
     AND public.has_role(v_viewer, 'moderator'::public.app_role) IS NOT TRUE THEN
    RAISE EXCEPTION 'Solo quien administra la comunidad puede hacer esto.' USING ERRCODE = '42501';
  END IF;

  SELECT e.* INTO v_evento
    FROM public.community_events e
   WHERE e.id = p_event_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ese evento no esta disponible.' USING ERRCODE = 'P0002';
  END IF;

  -- Ya cancelado: lo mismo, sin otro aviso.
  IF v_evento.cancelado_at IS NOT NULL THEN
    RETURN jsonb_build_object('cancelado', true);
  END IF;

  UPDATE public.community_events e
     SET cancelado_at = now(),
         updated_at   = now()
   WHERE e.id = p_event_id;

  -- El aviso, solo si el evento se ve (comunidad viva, evento no oculto) y no
  -- ha terminado: las asistencias a uno terminado sobreviven a la salida y al
  -- veto, y el aviso le llevaria el titulo a quien ya no esta.
  SELECT c.nombre INTO v_nombre
    FROM public.communities c
   WHERE c.id = v_comunidad
     AND c.is_hidden = FALSE
     AND c.archived_at IS NULL;
  IF FOUND
     AND NOT v_evento.oculto_por_moderacion
     AND public.comunidad_evento_fin(v_evento.inicia_at, v_evento.termina_at) >= now() THEN
    PERFORM public.comunidad_notifica_varios(
      ARRAY(SELECT r.user_id
              FROM public.community_event_rsvps r
             WHERE r.event_id = p_event_id
               AND r.user_id <> v_viewer
               AND NOT (r.user_id = ANY ((SELECT vicino_guard.bloqueados_conmigo())::uuid[]))),
      'comunidad_evento',
      'Evento cancelado en ' || v_nombre,
      v_evento.titulo || ' ('
        || to_char(v_evento.inicia_at AT TIME ZONE INTERVAL '-06:00', 'DD/MM/YYYY, FMHH12:MI a.m.')
        || ') fue cancelado.',
      jsonb_build_object('community_id', v_comunidad, 'event_id', p_event_id, 'accion', 'cancelado'));
  END IF;

  RETURN jsonb_build_object('cancelado', true);
END;
$function$;

comment on function public.cancelar_evento_comunidad(uuid) is
  'El mando (owner o moderador), o un admin o moderador de VICINO (has_role), cancela un evento y recibe {cancelado: true}. Exige sesion, cuenta no suspendida y el evento (P0002 si no existe). Toma la llave comunidad:mando:<comunidad> antes de la fila del evento (FOR UPDATE); no toma comunidad:eventos:<comunidad> ni escribe publicaciones ni communities. Escribe la fila del evento una sola vez. Cancela con la comunidad en cualquier estado y tambien un evento oculto por moderacion o terminado. Si ya estaba cancelado devuelve lo mismo, sin avisar otra vez ni mover cancelado_at. Si no, pone cancelado_at y avisa "cancelado" (comunidad_evento) a quien asiste, menos quien cancela y quien tenga bloqueo con quien cancela, solo con la comunidad viva, el evento no oculto y sin terminar (comunidad_evento_fin >= now()). Un evento terminado se cancela sin aviso: corrige el registro, y sus asistencias sobreviven a la salida y al veto, asi que el aviso le llevaria el titulo a ex miembros y vetados. Las asistencias se quedan.';

revoke all on function public.cancelar_evento_comunidad(uuid) from public, anon, authenticated;
grant execute on function public.cancelar_evento_comunidad(uuid) to authenticated;

-- ===========================================================================
-- 4. FIJADAS (D4): fijar y quitar publicaciones del muro, y leerlas
--
-- Orden de llaves: fijar toma solo comunidad:fijar:<comunidad>, despues de
-- leer (sin bloquear) la comunidad de la publicacion y antes de mirar el
-- mando. No toma la llave de mando ni bloquea filas de evento ni de
-- communities: solo escribe community_post_pins, y la foranea de esa tabla
-- pide KEY SHARE de la publicacion y de la comunidad, que no estorba a nadie.
-- Asi no cruza el orden de la cabecera. La llave existe para que dos que
-- fijan a la vez en la misma comunidad cuenten una despues de la otra y el
-- tope no se pase.
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- 4.1 fijar_publicacion_comunidad: el mando de la comunidad de la publicacion
-- la fija (p_fijar true) o la quita (false) y recibe {fijada}.
--
-- Orden: sesion; cuenta no suspendida; datos; la publicacion existe (P0002
-- tanto para fijar como para quitar: si ya no existe, su fijada se fue con
-- ella); llave comunidad:fijar:<comunidad>; mando. Solo al FIJAR: es una
-- publicacion de muro y no un comentario (22023), no esta oculta (P0002), la
-- comunidad esta viva (P0002) y quedan lugares (23514). El tope cuenta solo
-- las fijadas cuya publicacion no esta oculta: una oculta por moderacion no
-- gasta lugar. QUITAR siempre funciona para el mando, tambien con la
-- publicacion oculta o la comunidad caida, para que una fila de fijada nunca
-- quede atorada. Fijar o quitar dos veces no falla ni duplica; repetir una
-- fijada no choca con el tope.
-- ---------------------------------------------------------------------------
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

comment on function public.fijar_publicacion_comunidad(uuid, boolean) is
  'El mando (owner o moderador) de la comunidad de la publicacion la fija (p_fijar true) o la quita (false) y recibe {fijada}. Exige sesion, cuenta no suspendida y datos (22023). Una publicacion que ya no existe da P0002 al fijar y al quitar. Toma solo la llave comunidad:fijar:<comunidad>, antes de mirar el mando; no toma la de mando ni bloquea filas de evento o de communities. Al fijar: solo publicaciones de muro (22023 con un comentario), no ocultas ni de una comunidad caida (P0002) y hasta comunidades_limite(''fijadas'') contando solo las fijadas cuya publicacion no esta oculta (23514). Quitar siempre funciona para el mando, tambien con la publicacion oculta. Fijar o quitar dos veces no falla.';

revoke all on function public.fijar_publicacion_comunidad(uuid, boolean) from public, anon, authenticated;
grant execute on function public.fijar_publicacion_comunidad(uuid, boolean) to authenticated;

-- ---------------------------------------------------------------------------
-- 4.2 publicaciones_fijadas_de_comunidad: las fijadas de una comunidad, con
-- las columnas de feed_muro_comunidad en el mismo orden y fijada_at al final.
-- Cada fila pasa por puedo_ver_publicacion (comunidad viva, publica o
-- miembro, no oculta, autor sin bloqueo ni suspension), asi que no pide una
-- comprobacion de comunidad aparte. author_nombre sale de profile_public_name.
-- Como mucho comunidades_limite('fijadas') filas, la mas reciente primero:
-- una fijada oculta que la moderacion restaura despues de que su lugar se
-- reuso no hace pasar el muro del tope. Nunca devuelve quien fijo.
-- ---------------------------------------------------------------------------
create or replace function public.publicaciones_fijadas_de_comunidad(p_community_id uuid)
returns table (
  id uuid, community_id uuid, community_nombre text, community_es_privada boolean,
  author_id uuid, author_nombre text, author_foto text, author_trust_level text,
  cuerpo text, imagenes text[], created_at timestamp with time zone,
  likes_count integer, comentarios_count integer, le_di_like boolean,
  fijada_at timestamp with time zone
)
language sql
stable security definer
set search_path to ''
as $function$
  select p.id, p.community_id, c.nombre, c.es_privada,
         p.author_id,
         public.profile_public_name(au.nombre, au.es_vendedor, au.seller_type, au.nombre_negocio),
         au.foto, au.trust_level::text,
         p.cuerpo, p.imagenes, p.created_at,
         p.likes_count, p.comentarios_count,
         (l.user_id is not null),
         x.created_at
    from public.community_post_pins x
    join public.community_posts p on p.id = x.post_id
    join public.communities c     on c.id = p.community_id
    join public.profiles au       on au.id = p.author_id
    left join public.community_post_likes l
           on l.post_id = p.id and l.user_id = (select auth.uid())
   where x.community_id = p_community_id
     and p.parent_post_id is null
     and public.puedo_ver_publicacion(p.id)
   order by x.created_at desc, p.id desc
   limit public.comunidades_limite('fijadas');
$function$;

comment on function public.publicaciones_fijadas_de_comunidad(uuid) is
  'Las publicaciones fijadas de una comunidad: las columnas de feed_muro_comunidad en el mismo orden mas fijada_at. Cada fila pasa por puedo_ver_publicacion, asi que quien no puede ver la publicacion (privada sin pertenencia, bloqueo, autor suspendido, oculta, comunidad caida) no la recibe. author_nombre con profile_public_name. A lo mas comunidades_limite(''fijadas'') filas, por fijada_at descendente. Nunca devuelve quien fijo.';

revoke all on function public.publicaciones_fijadas_de_comunidad(uuid) from public, anon, authenticated;
grant execute on function public.publicaciones_fijadas_de_comunidad(uuid) to authenticated;

-- ===========================================================================
-- 5. ORGANIZADOR (D5): un admin de VICINO verifica al organizador de una
-- comunidad, y se lee su identidad.
--
-- La insignia vale mientras communities.organizador_id = owner_id y ese perfil
-- no este oculto: si el mando pasa a otra persona, se apaga sola.
--
-- Orden de llaves: ninguna de las tres toma llaves advisory. Verificar escribe
-- solo la fila de communities, que va al final del orden de la cabecera, con
-- un solo UPDATE: el dueno se lee bajo el candado de la fila, asi que un
-- cambio de dueno en paralelo no deja la insignia en la persona equivocada.
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- 5.1 verificar_comunidad_organizador: un admin de VICINO verifica (p_verificar
-- true) o quita (false) la insignia y recibe {verificada}.
--
-- Orden: sesion; cuenta no suspendida; rol admin (un moderador global no);
-- datos; la comunidad existe (P0002); verificar exige dueno (22023). Funciona
-- con la comunidad en cualquier estado. Repetir no falla.
-- ---------------------------------------------------------------------------
create or replace function public.verificar_comunidad_organizador(p_community_id uuid, p_verificar boolean)
returns jsonb
language plpgsql
volatile security definer
set search_path to ''
as $function$
DECLARE
  v_viewer UUID;
  v_id     UUID;
BEGIN
  v_viewer := (SELECT auth.uid());
  IF v_viewer IS NULL THEN
    RAISE EXCEPTION 'Necesitas iniciar sesion.' USING ERRCODE = '42501';
  END IF;
  IF (SELECT vicino_guard.cuenta_suspendida()) THEN
    RAISE EXCEPTION 'Tu cuenta esta suspendida.' USING ERRCODE = '42501';
  END IF;
  IF public.has_role(v_viewer, 'admin'::public.app_role) IS NOT TRUE THEN
    RAISE EXCEPTION 'Solo un admin de VICINO puede verificar comunidades.' USING ERRCODE = '42501';
  END IF;
  IF p_community_id IS NULL OR p_verificar IS NULL THEN
    RAISE EXCEPTION 'Faltan datos.' USING ERRCODE = '22023';
  END IF;

  UPDATE public.communities c
     SET organizador_id             = CASE WHEN p_verificar THEN c.owner_id END,
         organizador_verificado_at  = CASE WHEN p_verificar THEN now() END,
         organizador_verificado_por = CASE WHEN p_verificar THEN v_viewer END
   WHERE c.id = p_community_id
     AND (NOT p_verificar OR c.owner_id IS NOT NULL)
  RETURNING c.id INTO v_id;

  IF v_id IS NULL THEN
    IF EXISTS (SELECT 1 FROM public.communities c WHERE c.id = p_community_id) THEN
      RAISE EXCEPTION 'Esa comunidad no tiene dueno.' USING ERRCODE = '22023';
    END IF;
    RAISE EXCEPTION 'Esa comunidad no esta disponible.' USING ERRCODE = 'P0002';
  END IF;

  RETURN jsonb_build_object('verificada', p_verificar);
END;
$function$;

comment on function public.verificar_comunidad_organizador(uuid, boolean) is
  'Un admin de VICINO (has_role admin; ni un moderador global) verifica (p_verificar true) o quita (false) al organizador de una comunidad y recibe {verificada}. Orden: sesion, cuenta no suspendida, admin (42501), datos (22023), comunidad inexistente (P0002), verificar sin dueno (22023). Verificar guarda organizador_id = owner_id, organizador_verificado_at = now() y organizador_verificado_por = quien verifica, con un solo UPDATE (el dueno se lee bajo el candado de la fila); quitar pone las tres en null. Funciona con la comunidad en cualquier estado; repetir no falla. No toma llaves advisory.';

revoke all on function public.verificar_comunidad_organizador(uuid, boolean) from public, anon, authenticated;
grant execute on function public.verificar_comunidad_organizador(uuid, boolean) to authenticated;

-- ---------------------------------------------------------------------------
-- 5.2 identidad_organizador: a lo mas una fila con el organizador verificado.
-- La comunidad se ve con la regla de detalle_comunidad (miembro, dueno, o
-- cualquiera con sesion si esta viva y sin bloqueo con el dueno), y la
-- insignia vale solo con organizador_id = owner_id y el perfil no oculto.
-- ---------------------------------------------------------------------------
create or replace function public.identidad_organizador(p_community_id uuid)
returns table (organizador_id uuid, nombre text, foto text, verificado_at timestamp with time zone)
language sql
stable security definer
set search_path to ''
as $function$
  select pr.id,
         public.profile_public_name(pr.nombre, pr.es_vendedor, pr.seller_type, pr.nombre_negocio),
         pr.foto,
         c.organizador_verificado_at
    from public.communities c
    join public.profiles pr on pr.id = c.organizador_id
   where c.id = p_community_id
     and (select auth.uid()) is not null
     and c.organizador_id = c.owner_id
     and pr.is_hidden = false
     and (
       exists (select 1 from public.community_members m
                where m.community_id = c.id
                  and m.user_id = (select auth.uid())
                  and m.left_at is null)
       or c.owner_id = (select auth.uid())
       or (c.is_hidden = false and c.archived_at is null
           and not public.hay_bloqueo_con(c.owner_id))
     );
$function$;

comment on function public.identidad_organizador(uuid) is
  'El organizador verificado de una comunidad: a lo mas una fila (organizador_id, nombre con profile_public_name, foto, verificado_at). Solo con sesion, con la regla de visibilidad de detalle_comunidad (miembro, dueno, o comunidad viva sin bloqueo con el dueno), con organizador_id = owner_id y el perfil no oculto (D5).';

revoke all on function public.identidad_organizador(uuid) from public, anon, authenticated;
grant execute on function public.identidad_organizador(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 5.3 buscar_comunidades_admin: el panel de admin busca comunidades por nombre.
-- Solo admin. p_texto se recorta y se escapa (\, % y _, en ese orden); vacio
-- lista todo. Orden: miembros descendente y id. Limite de 1 a 50, nulo = 30.
-- verificada sigue la regla de D5.
-- ---------------------------------------------------------------------------
create or replace function public.buscar_comunidades_admin(p_texto text default '', p_limite integer default 30)
returns table (
  id uuid, nombre text, es_privada boolean, miembros_count integer, oculta boolean, archivada boolean,
  dueno_id uuid, dueno_nombre text, verificada boolean, verificada_at timestamp with time zone
)
language plpgsql
stable security definer
set search_path to ''
as $function$
DECLARE
  v_viewer  UUID;
  v_texto   TEXT;
  v_patron  TEXT;
  v_limite  INTEGER;
BEGIN
  v_viewer := (SELECT auth.uid());
  IF v_viewer IS NULL THEN
    RAISE EXCEPTION 'Necesitas iniciar sesion.' USING ERRCODE = '42501';
  END IF;
  IF (SELECT vicino_guard.cuenta_suspendida()) THEN
    RAISE EXCEPTION 'Tu cuenta esta suspendida.' USING ERRCODE = '42501';
  END IF;
  IF public.has_role(v_viewer, 'admin'::public.app_role) IS NOT TRUE THEN
    RAISE EXCEPTION 'Solo un admin de VICINO puede verificar comunidades.' USING ERRCODE = '42501';
  END IF;

  v_texto  := btrim(COALESCE(p_texto, ''));
  v_patron := '%' || replace(replace(replace(v_texto, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  v_limite := LEAST(GREATEST(COALESCE(p_limite, 30), 1), 50);

  RETURN QUERY
  SELECT c.id, c.nombre, c.es_privada, c.miembros_count, c.is_hidden, (c.archived_at IS NOT NULL),
         c.owner_id,
         CASE WHEN o.id IS NULL THEN NULL
              ELSE public.profile_public_name(o.nombre, o.es_vendedor, o.seller_type, o.nombre_negocio) END,
         COALESCE(c.organizador_id = c.owner_id AND o.is_hidden = FALSE, FALSE),
         CASE WHEN c.organizador_id = c.owner_id AND o.is_hidden = FALSE
              THEN c.organizador_verificado_at END
    FROM public.communities c
    LEFT JOIN public.profiles o ON o.id = c.owner_id
   WHERE c.nombre ILIKE v_patron ESCAPE '\'
   ORDER BY c.miembros_count DESC, c.id
   LIMIT v_limite;
END;
$function$;

comment on function public.buscar_comunidades_admin(text, integer) is
  'Panel de admin: busca comunidades por nombre (ilike, con \, % y _ escapados; el texto se recorta y vacio lista todo). Solo has_role admin (42501 si no). Cada fila trae estado (oculta, archivada), dueno (profile_public_name) y verificada con la regla de D5 (organizador_id = owner_id y perfil no oculto). Orden por miembros_count descendente y id; limite de 1 a 50, nulo = 30.';

revoke all on function public.buscar_comunidades_admin(text, integer) from public, anon, authenticated;
grant execute on function public.buscar_comunidades_admin(text, integer) to authenticated;

-- ===========================================================================
-- 6. MIEMBROS (D6 y D7): sacar y vetar miembros, quitar el veto, la lista de
-- vetados y los numeros del mando.
--
-- El veto lo garantiza la base (1.10 y 1.11), no estas RPC: aqui solo se
-- escribe la fila de community_bans, en la misma transaccion que la salida,
-- asi que nunca queda un vetado activo.
--
-- Orden de llaves y filas (cabecera): sacar y quitar el veto toman primero
-- comunidad:membresia:<persona> (la de quien sale o vuelve, no la de quien
-- actua: la misma que toman las puertas y asistir) y despues
-- comunidad:mando:<comunidad>, como salir por alternar_membresia_comunidad, y
-- revisan el mando y los roles ya con las dos tomadas. Entre las dos llaves,
-- sacar bloquea por id los enlaces activos que la persona creo en la
-- comunidad, como canjear (membresia, filas de enlace, mando): nunca toma una
-- fila de enlace despues de la llave de mando. Crear un enlace toma esa misma
-- llave de membresia antes de revisar el mando (2.1), asi que un enlace que
-- la persona cree mientras la sacan lo revoca sacar, o ya no se crea.
-- Despues escribe la fila del miembro, cuyos triggers bloquean filas de
-- evento (asistencias_sueltas_al_salir) y al final communities
-- (comunidad_cuenta_miembros); revoca esos enlaces, luego sus solicitudes y
-- al final el veto. Sin la llave de membresia de la persona, un "Asistire"
-- que entrara justo despues del DELETE de ese trigger sobreviviria a la
-- salida y asistentes_count quedaria inflado. Residuo (cabecera): sacar
-- contra resolver_solicitud_union. Sacar y el borrado de cuenta de quien sale
-- (delete_user_data, seccion 7) toman primero la misma llave de membresia y
-- bloquean sus enlaces en el mismo orden: hacen fila.
--
-- Quitar el rol de moderador (quitar_moderador_comunidad) no revoca sus
-- enlaces: es un residuo aceptado, y la duena los revoca desde la lista de
-- Invitar.
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- 6.1 expulsar_miembro_comunidad: el mando saca a alguien y recibe
-- {expulsado: true, vetado}. El dueno saca a cualquiera menos a si mismo; un
-- moderador solo a member (D6). Nadie saca al dueno: solo se va el, con
-- alternar_membresia_comunidad, que traspasa el mando.
--
-- Orden: sesion; datos (p_vetar tampoco admite NULL); cuenta no suspendida; no
-- a si mismo (22023); la llave de membresia de la persona, sus enlaces
-- activos en la comunidad (bloqueados por id) y la llave de mando; la
-- comunidad existe (P0002); quien llama tiene el mando (42501); la persona es
-- miembro activo (P0002); su rol: al dueno no lo saca nadie y a un moderador
-- solo el dueno (42501). Funciona con la comunidad en cualquier estado, como
-- quitar_moderador_comunidad.
--
-- La salida es la de siempre (left_at y role = 'member'), asi que sus
-- triggers sueltan sus asistencias a eventos que no han terminado y bajan
-- miembros_count. Los enlaces activos que la persona creo en esta comunidad
-- se revocan en la misma transaccion, con veto o sin el, para que no los
-- siga repartiendo; los ya revocados conservan su fecha. Sus pendientes en
-- esta comunidad (un miembro activo no deberia tener, pero puede quedar una
-- suelta) se cancelan, resueltas por quien saca. Sacar siempre quita un pase
-- vigente: si la comunidad es
-- privada, o si la persona tiene un pase vigente aunque hoy sea publica, se
-- registra ademas una rechazada ya resuelta (solicitud_aceptada_vigente mira
-- la ultima resuelta). En una privada, para volver tendra que pedirlo y que
-- lo acepten, o entrar con un enlace que entre directo; en una publica entra
-- con un toque, y si se vuelve a cerrar el pase viejo no revive. Con p_vetar
-- (por omision si) se agrega el veto, y vetado dice si la persona queda
-- vetada. No se le avisa a nadie.
-- ---------------------------------------------------------------------------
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
-- 6.2 quitar_veto_comunidad: el mando quita el veto de una persona y recibe
-- {veto_quitado}: false si no habia, sin fallar. Las mismas llaves y en el
-- mismo orden que sacar, asi que un veto y su retiro se forman entre si y
-- detras de las puertas de esa persona. Despues entra con las reglas de
-- siempre: en una publica, con un toque; en una privada, pidiendolo (la
-- rechazada de la expulsion sigue quitando el pase) o con un enlace que entre
-- directo.
-- ---------------------------------------------------------------------------
create or replace function public.quitar_veto_comunidad(p_community_id uuid, p_user_id uuid)
returns jsonb
language plpgsql
volatile security definer
set search_path to ''
as $function$
DECLARE
  v_viewer  UUID;
  v_quitado BOOLEAN;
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
    hashtextextended('comunidad:membresia:' || p_user_id::text, 0));
  PERFORM pg_advisory_xact_lock(
    hashtextextended('comunidad:mando:' || p_community_id::text, 0));

  IF NOT EXISTS (SELECT 1 FROM public.communities c WHERE c.id = p_community_id) THEN
    RAISE EXCEPTION 'Esa comunidad no esta disponible.' USING ERRCODE = 'P0002';
  END IF;
  IF public.es_moderador_de_comunidad(p_community_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'Solo quien administra la comunidad puede hacer esto.' USING ERRCODE = '42501';
  END IF;

  DELETE FROM public.community_bans b
   WHERE b.community_id = p_community_id
     AND b.user_id      = p_user_id;
  v_quitado := FOUND;

  RETURN jsonb_build_object('veto_quitado', v_quitado);
END;
$function$;

comment on function public.quitar_veto_comunidad(uuid, uuid) is
  'El mando (owner o moderador, cuenta no suspendida) quita el veto de una persona y recibe {veto_quitado}; false si no habia, sin fallar. Toma comunidad:membresia:<persona> y despues comunidad:mando:<comunidad>, como sacar. Comunidad inexistente: P0002; sin mando: 42501. Despues la persona entra con las reglas de siempre (en una privada, la rechazada de la expulsion sigue quitando el pase).';

revoke all on function public.quitar_veto_comunidad(uuid, uuid) from public, anon, authenticated;
grant execute on function public.quitar_veto_comunidad(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 6.3 vetados_de_comunidad: los vetados de una comunidad, solo para el mando:
-- user_id, nombre visible (profile_public_name), foto y vetado_at, del veto
-- mas nuevo al mas viejo. Sin perfiles ocultos: una cuenta oculta no aparece
-- en listas nuevas (su veto sigue). Nunca dice quien veto.
-- ---------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------
-- 6.4 numeros_de_mi_comunidad: conteos para el mando (D7), nunca nada por
-- persona. Una sola fila:
--   miembros_activos: filas activas de community_members (como
--     miembros_count, perfiles ocultos incluidos: es un conteo, no una lista).
--   altas_7d y altas_30d: filas de community_members con joined_at en la
--     ventana, hayan salido o no. joined_at no se mueve al volver, asi que
--     salir y volver no es un alta.
--   altas_por_enlace: de siempre, personas distintas que canjearon un enlace
--     de esta comunidad y cuya fila de miembro aqui tiene joined_at >= ese
--     canje. Cuenta el canje 'miembro' y el 'solicitud' que despues aceptaron
--     (su fila de canje se queda en 'solicitud'); no cuenta a quien ya tenia
--     fila de antes y volvio por el enlace.
--   eventos_proximos: los que no han terminado (comunidad_evento_fin >=
--     now(), los que estan en curso incluidos), sin cancelados ni ocultos por
--     moderacion.
--   ultimos_eventos: arreglo de {event_id, titulo, inicia_at,
--     asistentes_count} de los 5 ultimos terminados, sin cancelados ni ocultos
--     (el titulo de un evento oculto no le llega a nadie, tampoco al mando),
--     del inicio mas reciente al mas viejo, como eventos_de_comunidad con
--     p_pasados. Sin ninguno, un arreglo vacio.
-- ---------------------------------------------------------------------------
create or replace function public.numeros_de_mi_comunidad(p_community_id uuid)
returns table (
  miembros_activos integer,
  altas_7d         integer,
  altas_30d        integer,
  altas_por_enlace integer,
  eventos_proximos integer,
  ultimos_eventos  jsonb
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
    SELECT
      (SELECT count(*)
         FROM public.community_members m
        WHERE m.community_id = p_community_id
          AND m.left_at IS NULL)::integer,
      (SELECT count(*)
         FROM public.community_members m
        WHERE m.community_id = p_community_id
          AND m.joined_at > now() - interval '7 days')::integer,
      (SELECT count(*)
         FROM public.community_members m
        WHERE m.community_id = p_community_id
          AND m.joined_at > now() - interval '30 days')::integer,
      (SELECT count(DISTINCT r.user_id)
         FROM public.community_invites i
         JOIN public.community_invite_redemptions r ON r.invite_id = i.id
         JOIN public.community_members m
           ON m.community_id = i.community_id
          AND m.user_id      = r.user_id
        WHERE i.community_id = p_community_id
          AND m.joined_at >= r.created_at)::integer,
      (SELECT count(*)
         FROM public.community_events e
        WHERE e.community_id = p_community_id
          AND e.cancelado_at IS NULL
          AND e.oculto_por_moderacion = false
          AND public.comunidad_evento_fin(e.inicia_at, e.termina_at) >= now())::integer,
      (SELECT COALESCE(jsonb_agg(jsonb_build_object('event_id',         u.id,
                                                    'titulo',           u.titulo,
                                                    'inicia_at',        u.inicia_at,
                                                    'asistentes_count', u.asistentes_count)
                                 ORDER BY u.inicia_at DESC, u.id), '[]'::jsonb)
         FROM (SELECT e.id, e.titulo, e.inicia_at, e.asistentes_count
                 FROM public.community_events e
                WHERE e.community_id = p_community_id
                  AND e.cancelado_at IS NULL
                  AND e.oculto_por_moderacion = false
                  AND public.comunidad_evento_fin(e.inicia_at, e.termina_at) < now()
                ORDER BY e.inicia_at DESC, e.id
                LIMIT 5) u);
END;
$function$;

comment on function public.numeros_de_mi_comunidad(uuid) is
  'Numeros de una comunidad para su mando (owner o moderador; 42501 si no), solo conteos y nunca nada por persona (D7). Una fila: miembros_activos (filas activas), altas_7d y altas_30d (filas de community_members con joined_at en la ventana, hayan salido o no), altas_por_enlace (de siempre: personas distintas que canjearon un enlace de la comunidad y cuya fila de miembro tiene joined_at >= ese canje, asi que cuenta tambien la solicitud aceptada despues), eventos_proximos (no terminados, sin cancelados ni ocultos por moderacion) y ultimos_eventos (arreglo de {event_id, titulo, inicia_at, asistentes_count} de los 5 ultimos terminados, sin cancelados ni ocultos, por inicio descendente; vacio si no hay).';

revoke all on function public.numeros_de_mi_comunidad(uuid) from public, anon, authenticated;
grant execute on function public.numeros_de_mi_comunidad(uuid) to authenticated;


-- ===========================================================================
-- 7. BORRADO DE CUENTA: delete_user_data toma lo que va a tocar antes de
--    escribir communities (D10).
--
-- El cuerpo es el de 20260912230000 (7.19), sin cambiar una linea. Solo se
-- agregan, entre las guardas y el primer borrado, los candados en el orden
-- de la cabecera ("Borrar una cuenta"): la llave de membresia de la persona,
-- sus enlaces (creada_por a NULL, contado en community_invites_anonymized),
-- la llave de mando de cada comunidad de la que es duena y, con FOR UPDATE
-- por id, las publicaciones y los eventos que el borrado escribe. Los
-- borrados se quedan donde estaban. Lo que esto cierra y lo que queda va en
-- la cabecera ("Residuos conocidos" y "Lo que cierra la seccion 7").
--
-- Misma firma, volatile, SECURITY DEFINER, search_path public y solo
-- service_role, como en produccion: CREATE OR REPLACE conserva el ACL, y el
-- REVOKE y el GRANT de abajo lo repiten.
--
-- Las tablas nuevas no necesitan sentencias propias: al borrar el perfil, sus
-- FK borran lo que es de la persona (canjes, asistencias, vetos contra ella) y
-- dejan en NULL lo que solo dice quien hizo algo (seccion 1).
-- ===========================================================================
CREATE OR REPLACE FUNCTION public.delete_user_data(target_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  deleted_summary JSONB := '{}'::JSONB;
  cnt INTEGER;
  v_comunidad  UUID;
  v_tocadas    INTEGER := 0;
  v_archivadas INTEGER := 0;
BEGIN
  IF auth.uid() IS NOT NULL AND auth.uid() != target_user_id THEN
    RAISE EXCEPTION 'Unauthorized: cannot delete another user''s data'
      USING ERRCODE = '42501';
  END IF;

  IF auth.uid() IS NULL
     AND coalesce(current_setting('request.jwt.claims', true)::jsonb ->> 'role', '') <> 'service_role'
     AND session_user <> 'postgres' THEN
    RAISE EXCEPTION 'Unauthorized: sin sesion propia esta funcion solo la puede llamar service_role'
      USING ERRCODE = '42501';
  END IF;

  -- ---------------------------------------------------------------------
  -- CANDADOS (20261207100000, seccion 7). Antes de escribir nada, lo que el
  -- borrado va a tocar, en el orden de la cabecera de esa migracion.
  -- ---------------------------------------------------------------------
  -- 1. La llave de membresia de la persona: salir, sacarla, asistir,
  --    canjear y crear un enlace la toman primero, y hacen fila con esto.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('comunidad:membresia:' || target_user_id::text, 0));

  -- 2. Sus enlaces, por id, y creada_por a NULL. El ON DELETE SET NULL del
  --    perfil lo haria al final, con communities ya tomada; se hace aqui y
  --    se cuenta, como resolved_by.
  PERFORM 1
     FROM public.community_invites i
    WHERE i.creada_por = target_user_id
    ORDER BY i.id
      FOR UPDATE;
  UPDATE public.community_invites SET creada_por = NULL
   WHERE creada_por = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('community_invites_anonymized', cnt);

  -- 3. La llave de mando de cada comunidad de la que es duena, por id. El
  --    traspaso de abajo la vuelve a pedir, y es reentrante.
  FOR v_comunidad IN
    SELECT m.community_id
      FROM public.community_members m
     WHERE m.user_id = target_user_id
       AND m.left_at IS NULL
       AND m.role    = 'owner'
     ORDER BY m.community_id
  LOOP
    PERFORM pg_advisory_xact_lock(
      hashtextextended('comunidad:mando:' || v_comunidad::text, 0));
  END LOOP;

  -- 4. Las publicaciones que el borrado escribe: las suyas, las madres de
  --    sus comentarios (comentarios_count) y las que le gustaron
  --    (likes_count). Y los hilos de los eventos del paso 5, sean de quien
  --    sean: si creo un evento y va a el, la cascada escribe esa fila dos
  --    veces y la segunda vuelve a correr la FK del hilo (FOR KEY SHARE);
  --    con el hilo ya tomado, no espera.
  PERFORM 1
     FROM public.community_posts p
    WHERE p.id IN (SELECT p2.id FROM public.community_posts p2
                    WHERE p2.author_id = target_user_id
                   UNION
                   SELECT p2.parent_post_id FROM public.community_posts p2
                    WHERE p2.author_id = target_user_id
                   UNION
                   SELECT l.post_id FROM public.community_post_likes l
                    WHERE l.user_id = target_user_id
                   UNION
                   SELECT e.post_id FROM public.community_events e
                    WHERE e.creado_por = target_user_id
                       OR e.id IN (SELECT r.event_id FROM public.community_event_rsvps r
                                    WHERE r.user_id = target_user_id))
    ORDER BY p.id
      FOR UPDATE;

  -- 5. Los eventos que el borrado escribe: los que creo (creado_por), a los
  --    que va (asistentes_count) y los de los hilos que escribio (post_id).
  PERFORM 1
     FROM public.community_events e
    WHERE e.creado_por = target_user_id
       OR e.id IN (SELECT r.event_id FROM public.community_event_rsvps r
                    WHERE r.user_id = target_user_id)
       OR e.post_id IN (SELECT p2.id FROM public.community_posts p2
                         WHERE p2.author_id = target_user_id)
    ORDER BY e.id
      FOR UPDATE;

  -- Messages authored by user
  DELETE FROM public.messages WHERE autor_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('messages', cnt);

  -- Chats where user is buyer or seller
  DELETE FROM public.chats
    WHERE comprador_id = target_user_id OR vendedor_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('chats', cnt);

  -- Favorites
  DELETE FROM public.favorites WHERE usuario_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('favorites', cnt);

  -- Reviews authored by user
  DELETE FROM public.reviews WHERE reviewer_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('reviews_authored', cnt);

  DELETE FROM public.reviews
    WHERE product_id IN (
      SELECT id FROM public.products_services WHERE creador_id = target_user_id
    );
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('reviews_on_user_products', cnt);

  UPDATE public.reviews
    SET reviewed_id = NULL,
        anonymized_at = NOW()
    WHERE reviewed_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('reviews_received_anonymized', cnt);

  -- Sale confirmations (English column names in this table)
  DELETE FROM public.sale_confirmations
    WHERE buyer_id = target_user_id OR seller_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('sale_confirmations', cnt);

  -- Coupons
  DELETE FROM public.coupons WHERE vendedor_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('coupons', cnt);

  -- Disputes
  DELETE FROM public.disputes
    WHERE reporter_id = target_user_id OR reported_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('disputes', cnt);

  -- Notifications
  DELETE FROM public.notifications WHERE user_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('notifications', cnt);

  -- Verifications (seller + trust)
  DELETE FROM public.seller_verification WHERE user_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('seller_verifications', cnt);

  DELETE FROM public.trust_level_verification WHERE user_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('trust_verifications', cnt);

  -- Bookings
  DELETE FROM public.bookings
    WHERE comprador_id = target_user_id OR vendedor_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('bookings', cnt);

  -- Service availability (via user's listings)
  DELETE FROM public.service_availability
    WHERE servicio_id IN (
      SELECT id FROM public.products_services WHERE creador_id = target_user_id
    );
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('service_availability', cnt);

  -- Product variants (via user's products)
  DELETE FROM public.product_variants
    WHERE producto_id IN (
      SELECT id FROM public.products_services WHERE creador_id = target_user_id
    );
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('product_variants', cnt);

  -- Media assets for user's products/services
  DELETE FROM public.media_assets
    WHERE owner_type IN ('producto', 'servicio')
      AND owner_id IN (
        SELECT id FROM public.products_services WHERE creador_id = target_user_id
      );
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('media_assets_products', cnt);

  -- Media assets for user's profile
  DELETE FROM public.media_assets
    WHERE owner_type = 'profile' AND owner_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('media_assets_profile', cnt);

  -- Products and services
  DELETE FROM public.products_services WHERE creador_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('products_services', cnt);

  -- Roles
  DELETE FROM public.user_roles WHERE user_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('user_roles', cnt);

  -- ---------------------------------------------------------------------
  -- COMUNIDADES (bloque de 20260912220000, con las dos sentencias de
  -- solicitudes anadidas en 20260912230000). Primero el MANDO, luego el
  -- CONTENIDO.
  -- ---------------------------------------------------------------------
  FOR v_comunidad IN
    SELECT m.community_id
      FROM public.community_members m
     WHERE m.user_id = target_user_id
       AND m.left_at IS NULL
       AND m.role    = 'owner'
     ORDER BY m.community_id
  LOOP
    PERFORM public.comunidad_traspasa_mando(v_comunidad, target_user_id);
    v_tocadas := v_tocadas + 1;
    IF EXISTS (SELECT 1 FROM public.communities c
                WHERE c.id = v_comunidad AND c.owner_id IS NULL) THEN
      v_archivadas := v_archivadas + 1;
    END IF;
  END LOOP;
  deleted_summary := deleted_summary
    || jsonb_build_object('communities_traspasadas', v_tocadas)
    || jsonb_build_object('communities_archivadas',  v_archivadas);

  DELETE FROM public.community_post_likes WHERE user_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('community_post_likes', cnt);

  DELETE FROM public.community_posts WHERE author_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('community_posts', cnt);

  -- NUEVO (20260912230000): las solicitudes propias se borran (la FK ya lo
  -- haria en cascada; se enumera para que el log de cumplimiento lo cuente) y
  -- las que esta persona RESOLVIO pierden el resolved_by (ON DELETE SET NULL
  -- tambien lo haria; se hace explicito y se cuenta, como reviews_received).
  DELETE FROM public.community_join_requests WHERE user_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('community_join_requests', cnt);

  UPDATE public.community_join_requests SET resolved_by = NULL
   WHERE resolved_by = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('community_join_requests_resolved_anonymized', cnt);

  DELETE FROM public.community_members WHERE user_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('community_memberships', cnt);

  DELETE FROM public.community_post_quota WHERE user_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('community_post_quota', cnt);

  -- Profile (last, before auth.users)
  DELETE FROM public.profiles WHERE id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('profile', cnt);

  -- Audit log
  INSERT INTO public.account_deletion_log (
    deleted_user_id,
    deleted_at,
    summary
  ) VALUES (
    target_user_id,
    NOW(),
    deleted_summary
  );

  RETURN jsonb_build_object(
    'success', true,
    'user_id', target_user_id,
    'deleted_at', NOW(),
    'summary', deleted_summary
  );
END;
$function$;

COMMENT ON FUNCTION public.delete_user_data(uuid) IS
  'Borrado de cuenta. Enumera y cuenta a mano cada tabla porque deleted_summary se archiva en account_deletion_log como evidencia. Desde 20261207100000, antes de escribir nada, toma la llave comunidad:membresia de la persona, bloquea sus enlaces y les pone creada_por a NULL (community_invites_anonymized), toma la llave de mando de cada comunidad de la que es duena y bloquea con FOR UPDATE, por id, las publicaciones y los eventos que va a escribir: el orden de la cabecera de esa migracion, para no cruzarse (40P01) con salir, sacar, asistir, canjear ni con moderar el hilo de un evento. Incluye el traspaso determinista del mando (comunidad_traspasa_mando), las solicitudes de union propias y la anonimizacion de resolved_by. Solo service_role (o SQL directo como postgres).';

revoke all on function public.delete_user_data(uuid) from public, anon, authenticated;
grant execute on function public.delete_user_data(uuid) to service_role;


-- ===========================================================================
-- UNA SOLA FIRMA POR FUNCION. Dos funciones con el mismo nombre y distinta
-- firma rompen la llamada por PostgREST (PGRST203: no sabe cual elegir). Cada
-- funcion que esta migracion crea o reescribe tiene que quedar con una sola.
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
              'comunidades_limite', 'comunidad_evento_fin',
              'comunidad_veto_bloquea_membresia', 'comunidad_veto_bloquea_solicitud',
              'comunidad_evento_cuenta_asistentes', 'comunidad_salida_borra_asistencias',
              'evento_sigue_moderacion_del_hilo',
              'crear_invitacion_comunidad', 'revocar_invitacion_comunidad',
              'invitaciones_de_comunidad', 'canjear_invitacion_comunidad',
              'vista_invitacion_comunidad', 'comunidad_notifica_varios',
              'comunidad_ve_eventos', 'crear_evento_comunidad', 'alternar_asistencia_evento',
              'eventos_de_comunidad', 'detalle_evento', 'eventos_de_publicaciones',
              'asistentes_de_evento', 'editar_evento_comunidad', 'cancelar_evento_comunidad',
              'fijar_publicacion_comunidad', 'publicaciones_fijadas_de_comunidad',
              'verificar_comunidad_organizador', 'identidad_organizador',
              'buscar_comunidades_admin', 'expulsar_miembro_comunidad',
              'quitar_veto_comunidad', 'vetados_de_comunidad', 'numeros_de_mi_comunidad',
              'delete_user_data'
            ]) AS f(nombre)) u
   WHERE u.n <> 1;

  IF v_mal IS NOT NULL THEN
    RAISE EXCEPTION 'SOBRECARGAS: cada funcion de esta migracion tiene que tener una sola firma (PGRST203): %',
      v_mal;
  END IF;
END
$sin_sobrecargas$;


-- ===========================================================================
-- VERIFICACION. La base, como la deja esta migracion, es la que promete la
-- cabecera; si algo no lo es, la migracion entera aborta con
-- "VERIFY: <que no esta>".
--   - Las seis tablas: existen, con RLS, sin policies, y sin privilegio de
--     tabla ni de columna para PUBLIC, anon ni authenticated.
--   - Las tres columnas de organizador de communities: ningun privilegio
--     para anon ni authenticated.
--   - Cada funcion que la migracion crea o reescribe: existe; PUBLIC y anon
--     no la ejecutan; authenticated ejecuta las RPC y nada mas (la vista
--     previa del enlace y delete_user_data, solo service_role); SECURITY
--     DEFINER salvo las dos puras (comunidades_limite y
--     comunidad_evento_fin); search_path fijo. service_role ejecuta lo nuevo
--     por los privilegios por omision de Supabase, y no se le quita.
--   - comunidades_limite: cada clave da su valor (las 20 de antes y las 6
--     nuevas).
--   - Los cinco triggers existen, encendidos, con su funcion y su tipo; en
--     community_members, asistencias_sueltas_al_salir corre antes que el que
--     cuenta miembros (los AFTER de una tabla corren por nombre).
--   - canjear y asistir bloquean con FOR UPDATE, y delete_user_data toma la
--     llave de membresia y anonimiza los enlaces antes del traspaso de mando.
-- ===========================================================================
DO $verify$
DECLARE
  v_tabla      text;
  v_oid        oid;
  v_rls        boolean;
  v_mal        text;
  v_rol        text;
  v_columna    text;
  v_privilegio text;
  v_firma      text;
  v_quien      text;
  v_definer    boolean;
  v_proc       oid;
  v_clave      text;
  v_valor      integer;
  v_real       integer;
  v_trg        record;
  v_trigger    record;
  v_def        text;
BEGIN
  -- Las seis tablas.
  FOREACH v_tabla IN ARRAY ARRAY['community_invites', 'community_invite_redemptions',
                                 'community_events', 'community_event_rsvps',
                                 'community_bans', 'community_post_pins'] LOOP
    v_oid := to_regclass('public.' || v_tabla);
    IF v_oid IS NULL THEN
      RAISE EXCEPTION 'VERIFY: falta la tabla public.%', v_tabla;
    END IF;
    SELECT c.relrowsecurity INTO v_rls FROM pg_catalog.pg_class c WHERE c.oid = v_oid;
    IF NOT v_rls THEN
      RAISE EXCEPTION 'VERIFY: public.% no tiene RLS', v_tabla;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_policy p WHERE p.polrelid = v_oid) THEN
      RAISE EXCEPTION 'VERIFY: public.% tiene policies y no debe tener ninguna', v_tabla;
    END IF;
    SELECT string_agg(x.que, ', ' ORDER BY x.que) INTO v_mal
      FROM (SELECT a.privilege_type || ' a '
                   || CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END AS que
              FROM pg_catalog.pg_class c,
                   LATERAL aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
             WHERE c.oid = v_oid
               AND (a.grantee = 0 OR a.grantee IN ('anon'::regrole, 'authenticated'::regrole))) x;
    IF v_mal IS NOT NULL THEN
      RAISE EXCEPTION 'VERIFY: privilegio de tabla en public.%: %', v_tabla, v_mal;
    END IF;
    SELECT string_agg(x.que, ', ' ORDER BY x.que) INTO v_mal
      FROM (SELECT a.privilege_type || ' (' || t.attname || ') a '
                   || CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END AS que
              FROM pg_catalog.pg_attribute t,
                   LATERAL aclexplode(t.attacl) a
             WHERE t.attrelid = v_oid
               AND t.attnum > 0
               AND NOT t.attisdropped
               AND t.attacl IS NOT NULL
               AND (a.grantee = 0 OR a.grantee IN ('anon'::regrole, 'authenticated'::regrole))) x;
    IF v_mal IS NOT NULL THEN
      RAISE EXCEPTION 'VERIFY: privilegio de columna en public.%: %', v_tabla, v_mal;
    END IF;
  END LOOP;

  -- Las tres columnas de organizador: existen y no se conceden.
  FOREACH v_columna IN ARRAY ARRAY['organizador_id', 'organizador_verificado_at',
                                   'organizador_verificado_por'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute t
                    WHERE t.attrelid = 'public.communities'::regclass
                      AND t.attname = v_columna
                      AND NOT t.attisdropped) THEN
      RAISE EXCEPTION 'VERIFY: falta la columna public.communities.%', v_columna;
    END IF;
  END LOOP;
  FOREACH v_rol IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    FOREACH v_columna IN ARRAY ARRAY['organizador_id', 'organizador_verificado_at',
                                     'organizador_verificado_por'] LOOP
      FOREACH v_privilegio IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'REFERENCES'] LOOP
        IF has_column_privilege(v_rol, 'public.communities', v_columna, v_privilegio) THEN
          RAISE EXCEPTION 'VERIFY: % puede % en public.communities.%: las columnas de organizador no se conceden',
            v_rol, v_privilegio, v_columna;
        END IF;
      END LOOP;
    END LOOP;
  END LOOP;

  -- Las funciones: quien las ejecuta, SECURITY DEFINER y search_path fijo.
  FOR v_firma, v_quien, v_definer IN
    SELECT f.firma, f.quien, f.definer
      FROM (VALUES
        ('public.comunidades_limite(text)',                                     'authenticated', false),
        ('public.comunidad_evento_fin(timestamptz, timestamptz)',               'nadie',         false),
        ('public.comunidad_veto_bloquea_membresia()',                           'nadie',         true),
        ('public.comunidad_veto_bloquea_solicitud()',                           'nadie',         true),
        ('public.comunidad_evento_cuenta_asistentes()',                         'nadie',         true),
        ('public.comunidad_salida_borra_asistencias()',                         'nadie',         true),
        ('public.evento_sigue_moderacion_del_hilo()',                           'nadie',         true),
        ('public.crear_invitacion_comunidad(uuid, integer, integer, boolean)',  'authenticated', true),
        ('public.revocar_invitacion_comunidad(uuid)',                           'authenticated', true),
        ('public.invitaciones_de_comunidad(uuid)',                              'authenticated', true),
        ('public.canjear_invitacion_comunidad(text)',                           'authenticated', true),
        ('public.vista_invitacion_comunidad(text)',                             'service_role',  true),
        ('public.comunidad_notifica_varios(uuid[], text, text, text, jsonb)',   'nadie',         true),
        ('public.comunidad_ve_eventos(uuid)',                                   'nadie',         true),
        ('public.crear_evento_comunidad(uuid, text, timestamptz, text, text, timestamptz, text, '
           || 'double precision, double precision, text, integer)',             'authenticated', true),
        ('public.alternar_asistencia_evento(uuid, boolean)',                    'authenticated', true),
        ('public.eventos_de_comunidad(uuid, boolean, integer)',                 'authenticated', true),
        ('public.detalle_evento(uuid)',                                         'authenticated', true),
        ('public.eventos_de_publicaciones(uuid[])',                             'authenticated', true),
        ('public.asistentes_de_evento(uuid, integer, timestamptz)',             'authenticated', true),
        ('public.editar_evento_comunidad(uuid, text, timestamptz, text, text, timestamptz, text, '
           || 'double precision, double precision, text, integer)',             'authenticated', true),
        ('public.cancelar_evento_comunidad(uuid)',                              'authenticated', true),
        ('public.fijar_publicacion_comunidad(uuid, boolean)',                   'authenticated', true),
        ('public.publicaciones_fijadas_de_comunidad(uuid)',                     'authenticated', true),
        ('public.verificar_comunidad_organizador(uuid, boolean)',               'authenticated', true),
        ('public.identidad_organizador(uuid)',                                  'authenticated', true),
        ('public.buscar_comunidades_admin(text, integer)',                      'authenticated', true),
        ('public.expulsar_miembro_comunidad(uuid, uuid, boolean)',              'authenticated', true),
        ('public.quitar_veto_comunidad(uuid, uuid)',                            'authenticated', true),
        ('public.vetados_de_comunidad(uuid)',                                   'authenticated', true),
        ('public.numeros_de_mi_comunidad(uuid)',                                'authenticated', true),
        ('public.delete_user_data(uuid)',                                       'service_role',  true)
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
    IF v_quien = 'service_role' AND NOT has_function_privilege('service_role', v_proc, 'EXECUTE') THEN
      RAISE EXCEPTION 'VERIFY: service_role no ejecuta %', v_firma;
    END IF;
    IF v_definer AND NOT (SELECT p.prosecdef FROM pg_catalog.pg_proc p WHERE p.oid = v_proc) THEN
      RAISE EXCEPTION 'VERIFY: % no es SECURITY DEFINER', v_firma;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                    WHERE p.oid = v_proc
                      AND p.proconfig && ARRAY['search_path=""', 'search_path=public']) THEN
      RAISE EXCEPTION 'VERIFY: % no tiene search_path fijo', v_firma;
    END IF;
  END LOOP;

  -- Los topes: cada clave da su valor.
  FOR v_clave, v_valor IN
    SELECT k.clave, k.valor
      FROM (VALUES
        ('comunidades_fundadas_vivas', 3), ('comunidades_fundadas_24h', 1),
        ('separacion_propias_metros', 1000), ('membresias_vivas', 20),
        ('membresias_altas_24h', 10), ('publicaciones_24h', 10), ('comentarios_24h', 60),
        ('reacciones_24h', 300), ('descripciones_24h', 10), ('pagina_muro', 30),
        ('pagina_descubrir', 30), ('radio_descubrir_metros', 5000),
        ('solicitudes_union_24h', 10), ('moderadores_por_comunidad', 5), ('centros_24h', 2),
        ('centro_radio_metros', 1000), ('pagina_solicitudes', 30), ('moderadores_24h', 10),
        ('imagenes_por_publicacion', 4), ('ruta_imagen_caracteres', 512),
        ('invitaciones_vigentes', 10), ('invitaciones_24h', 20), ('eventos_24h', 5),
        ('eventos_proximos', 30), ('fijadas', 3), ('aviso_cambio_minutos', 60)
      ) AS k(clave, valor)
  LOOP
    BEGIN
      v_real := public.comunidades_limite(v_clave);
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'VERIFY: comunidades_limite(%) da un error y debe dar %', v_clave, v_valor;
    END;
    IF v_real IS DISTINCT FROM v_valor THEN
      RAISE EXCEPTION 'VERIFY: comunidades_limite(%) da % y debe dar %', v_clave, v_real, v_valor;
    END IF;
  END LOOP;

  -- Los cinco triggers. tgtype: 1 por fila, 2 BEFORE, 4 INSERT, 8 DELETE,
  -- 16 UPDATE.
  FOR v_trigger IN
    SELECT t.tabla, t.nombre, t.funcion, t.tipo, t.que
      FROM (VALUES
        ('community_members', 'comunidad_veto_membresia',
         'public.comunidad_veto_bloquea_membresia()', 23, 'BEFORE INSERT OR UPDATE, por fila'),
        ('community_join_requests', 'comunidad_veto_solicitud',
         'public.comunidad_veto_bloquea_solicitud()', 23, 'BEFORE INSERT OR UPDATE, por fila'),
        ('community_event_rsvps', 'evento_cuenta_asistentes',
         'public.comunidad_evento_cuenta_asistentes()', 13, 'AFTER INSERT OR DELETE, por fila'),
        ('community_members', 'asistencias_sueltas_al_salir',
         'public.comunidad_salida_borra_asistencias()', 17, 'AFTER UPDATE, por fila'),
        ('community_posts', 'evento_sigue_moderacion_del_hilo',
         'public.evento_sigue_moderacion_del_hilo()', 19, 'BEFORE UPDATE, por fila')
      ) AS t(tabla, nombre, funcion, tipo, que)
  LOOP
    SELECT tg.tgfoid, tg.tgtype, tg.tgenabled INTO v_trg
      FROM pg_catalog.pg_trigger tg
     WHERE tg.tgrelid = to_regclass('public.' || v_trigger.tabla)
       AND tg.tgname = v_trigger.nombre
       AND NOT tg.tgisinternal;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'VERIFY: falta el trigger % en public.%', v_trigger.nombre, v_trigger.tabla;
    END IF;
    IF v_trg.tgenabled NOT IN ('O', 'A') THEN
      RAISE EXCEPTION 'VERIFY: el trigger % esta apagado', v_trigger.nombre;
    END IF;
    IF v_trg.tgfoid IS DISTINCT FROM to_regprocedure(v_trigger.funcion) THEN
      RAISE EXCEPTION 'VERIFY: el trigger % no llama a %', v_trigger.nombre, v_trigger.funcion;
    END IF;
    IF v_trg.tgtype <> v_trigger.tipo THEN
      RAISE EXCEPTION 'VERIFY: el trigger % no es %: tgtype %, se esperaba %',
        v_trigger.nombre, v_trigger.que, v_trg.tgtype, v_trigger.tipo;
    END IF;
  END LOOP;

  -- En community_members, soltar las asistencias antes de contar miembros: el
  -- trigger que cuenta (comunidad_cuenta_miembros) tiene que ir despues de
  -- asistencias_sueltas_al_salir por nombre (seccion 1.13).
  v_proc := to_regprocedure('public.comunidad_cuenta_miembros()');
  IF v_proc IS NULL OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger tg
                                    WHERE tg.tgrelid = 'public.community_members'::regclass
                                      AND tg.tgfoid = v_proc
                                      AND NOT tg.tgisinternal) THEN
    RAISE EXCEPTION 'VERIFY: falta en public.community_members el trigger que cuenta miembros (comunidad_cuenta_miembros)';
  END IF;
  SELECT string_agg(tg.tgname::text, ', ' ORDER BY tg.tgname::text) INTO v_mal
    FROM pg_catalog.pg_trigger tg
   WHERE tg.tgrelid = 'public.community_members'::regclass
     AND tg.tgfoid = v_proc
     AND NOT tg.tgisinternal
     AND (tg.tgname::text COLLATE "C") <= 'asistencias_sueltas_al_salir';
  IF v_mal IS NOT NULL THEN
    RAISE EXCEPTION 'VERIFY: en public.community_members el trigger % corre antes que asistencias_sueltas_al_salir: contaria miembros antes de soltar las asistencias',
      v_mal;
  END IF;

  -- Las dos que bloquean la fila que van a escribir.
  FOREACH v_firma IN ARRAY ARRAY['public.canjear_invitacion_comunidad(text)',
                                 'public.alternar_asistencia_evento(uuid, boolean)'] LOOP
    v_def := regexp_replace(pg_get_functiondef(to_regprocedure(v_firma)), '--[^\n]*', '', 'g');
    IF v_def !~* 'for\s+update' THEN
      RAISE EXCEPTION 'VERIFY: % no bloquea con FOR UPDATE', v_firma;
    END IF;
  END LOOP;

  -- delete_user_data: la llave de membresia y los enlaces antes del traspaso
  -- de mando (seccion 7).
  v_def := regexp_replace(pg_get_functiondef('public.delete_user_data(uuid)'::regprocedure),
                          '--[^\n]*', '', 'g');
  IF position('comunidad_traspasa_mando(' in v_def) = 0 THEN
    RAISE EXCEPTION 'VERIFY: delete_user_data ya no hace el traspaso de mando';
  END IF;
  IF position('comunidad:membresia:' in v_def) = 0
     OR position('comunidad:membresia:' in v_def) > position('comunidad_traspasa_mando(' in v_def) THEN
    RAISE EXCEPTION 'VERIFY: delete_user_data no toma la llave de membresia antes del traspaso de mando';
  END IF;
  IF position('SET creada_por = NULL' in v_def) = 0
     OR position('SET creada_por = NULL' in v_def) > position('comunidad_traspasa_mando(' in v_def) THEN
    RAISE EXCEPTION 'VERIFY: delete_user_data no anonimiza los enlaces antes del traspaso de mando';
  END IF;
END
$verify$;

NOTIFY pgrst, 'reload schema';
