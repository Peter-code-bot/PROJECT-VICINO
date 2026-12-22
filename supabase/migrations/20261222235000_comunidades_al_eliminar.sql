-- ===========================================================================
-- Comunidades: que pasa con sus eventos y sus solicitudes al eliminar una, y la
-- misma guardia de cuenta en las puertas del mando.
--
-- QUE CAMBIA, sin tocar tablas, columnas, policies ni filas:
--   1. archivar_comunidad ("Eliminar comunidad" en la app) cancela los eventos
--      que faltan por terminar y avisa a quien marco "Asistire", con los
--      filtros de cancelar_evento_comunidad. Antes el evento se quedaba sin
--      cancelar, su pagina dejaba de abrir y a nadie le llegaba aviso.
--   2. mis_solicitudes_union ya no trae la solicitud pendiente de una
--      comunidad archivada u oculta: su enlace no abre y nadie puede
--      responderla. La fila no se toca, asi que vuelve a salir si la comunidad
--      se recupera. Las respondidas se quedan en el historial.
--   3. archivar_comunidad, nombrar_moderador_comunidad y
--      quitar_moderador_comunidad usan la guardia de cuenta de las demas
--      puertas del mando. Archivar como admin de VICINO queda como estaba.
--
-- ORDEN DE LLAVES Y FILAS de archivar_comunidad (el de la cabecera de
-- 20261214120000): comunidad:mando:<comunidad>, con la que hacen fila editar,
-- cancelar, salir y traspasar -> comunidad:eventos:<comunidad>, la de crear ->
-- las filas de evento, por id (FOR UPDATE), cada una escrita una sola vez ->
-- communities. Ninguna otra funcion toma las dos llaves. Asistir toma la fila
-- del evento: si marca antes, sale en la lista del aviso; si llega despues,
-- encuentra el evento cancelado. Los avisos no esperan a nadie:
-- comunidad_notifica_varios salta el perfil que este bloqueado.
-- Residuo conocido: crear_evento_comunidad mira que la comunidad siga viva antes
-- de pedir su llave. Un evento creado en el mismo instante en que se elimina la
-- comunidad puede quedar sin cancelar y mandar su aviso de evento nuevo; su
-- pagina no abre y nadie puede asistir.
--
-- EL AVISO va sin community_id ni event_id: esas dos paginas dejan de abrir al
-- archivar, y sin ellos la app lleva a la lista de comunidades.
--
-- RECUPERAR una comunidad a mano (archived_at a NULL) no devuelve sus eventos:
-- quien iba ya recibio el aviso de que se cancelaron.
--
-- ORDEN. Primero esta migracion y despues la web, que en el dialogo de eliminar
-- dice que los proximos eventos se cancelan con aviso. Ninguna firma cambia.
--
-- FRENO. Antes de cambiar nada comprueba que las cuatro funciones vivas son las
-- de sus migraciones (md5 del cuerpo, sin \r). Si alguna es otra, se detiene
-- sin aplicar nada y hay que rehacer el cambio sobre la definicion viva.
--
-- Reversion: docs/rollback/20261222235000_comunidades_al_eliminar_rollback.sql
-- ===========================================================================

-- ===========================================================================
-- Freno: las cuatro funciones vivas son las que esta migracion espera y existe
-- lo que usan. Si no, aqui se detiene sin aplicar nada.
-- ===========================================================================
DO $freno$
DECLARE
  v_firma text;
  f       record;
BEGIN
  FOREACH v_firma IN ARRAY ARRAY[
    'vicino_guard.cuenta_suspendida()',
    'vicino_guard.bloqueados_conmigo()',
    'public.comunidad_evento_fin(timestamptz, timestamptz)',
    'public.comunidad_notifica_varios(uuid[], text, text, text, jsonb)'
  ] LOOP
    IF to_regprocedure(v_firma) IS NULL THEN
      RAISE EXCEPTION 'FRENO: falta %, que esta migracion usa. No se aplica nada.', v_firma;
    END IF;
  END LOOP;

  FOR f IN
    SELECT e.nombre, e.firma, e.esperado, p.oid, p.prosecdef,
           md5(replace(p.prosrc, chr(13) || chr(10), chr(10))) AS vivo,
           (SELECT count(*) FROM pg_catalog.pg_proc x
             WHERE x.pronamespace = 'public'::regnamespace AND x.proname = e.nombre) AS definiciones
      FROM (VALUES
        ('archivar_comunidad',
         'public.archivar_comunidad(uuid)',
         'df792a2e9bf8f15ee31cb8d5948b9c76'),
        ('mis_solicitudes_union',
         'public.mis_solicitudes_union()',
         'cd1cbe74f851945e774c4bae6d2a15ce'),
        ('nombrar_moderador_comunidad',
         'public.nombrar_moderador_comunidad(uuid, uuid)',
         '064762352155607eb5a90413dfa6151e'),
        ('quitar_moderador_comunidad',
         'public.quitar_moderador_comunidad(uuid, uuid)',
         'bdf8d413034ed7e345a0fb82f5487a97')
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
      RAISE EXCEPTION 'FRENO: el cuerpo vivo de % es otro (md5 % y se esperaba %). No se aplica nada: o esta migracion ya esta aplicada, o hay que rehacer el cambio sobre la definicion viva.',
        f.firma, f.vivo, f.esperado;
    END IF;
  END LOOP;
END;
$freno$;

-- ===========================================================================
-- 1. archivar_comunidad: cancela los eventos que faltan por terminar, avisa a
-- quien iba y archiva, en la misma transaccion.
--
-- Lo demas sigue como en 20260912200000. Archivar LIBERA el nombre en su celda
-- (el indice unico es parcial por archived_at); ocultar por moderacion no. Las
-- publicaciones siguen ahi y dejan de leerse porque puedo_ver_publicacion exige
-- archived_at IS NULL. Archivar libera plazas del tope de 20 comunidades y
-- recuperarla a mano no las vuelve a comprobar.
--
-- Un evento terminado o ya cancelado no se toca. Uno oculto por moderacion se
-- cancela sin aviso, y si la oculta es la comunidad ninguno avisa: es la regla
-- de cancelar_evento_comunidad, para no mandar el titulo de algo que moderacion
-- retiro. Tampoco se avisa a quien elimina ni a quien tiene bloqueo con esa
-- persona; los perfiles ocultos los salta comunidad_notifica_varios.
-- ===========================================================================
create or replace function public.archivar_comunidad(p_community_id uuid)
returns jsonb
language plpgsql
volatile security definer
set search_path to 'public'
as $function$
DECLARE
  v_viewer UUID;
  v_nombre TEXT;
  v_oculta BOOLEAN;
  v_evento RECORD;
BEGIN
  v_viewer := (SELECT auth.uid());
  IF v_viewer IS NULL THEN
    RAISE EXCEPTION 'Necesitas iniciar sesion.' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('comunidad:mando:' || p_community_id::text, 0));
  PERFORM pg_advisory_xact_lock(
    hashtextextended('comunidad:eventos:' || p_community_id::text, 0));

  -- Un admin de VICINO, o el owner en su fila viva con la cuenta activa.
  IF public.has_role(v_viewer, 'admin'::app_role) IS NOT TRUE THEN
    IF (SELECT vicino_guard.cuenta_suspendida()) THEN
      RAISE EXCEPTION 'Tu cuenta esta suspendida.' USING ERRCODE = '42501';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM community_members m
                    WHERE m.community_id = p_community_id
                      AND m.user_id = v_viewer
                      AND m.left_at IS NULL
                      AND m.role = 'owner') THEN
      -- El mensaje dice "administra" y no "fundo" porque la guardia de arriba
      -- comprueba el MANDO (owner en la fila de membresia viva) o admin, no la
      -- autoria. Quien fundo y traspaso recibia un mensaje que le negaba haber
      -- fundado, y quien heredo el mando archivaba sin haber fundado nada.
      RAISE EXCEPTION 'Solo quien administra la comunidad puede archivarla.' USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Cero filas significa que el uuid no existe o que ya estaba archivada
  -- (hallazgo I-16): un admin, que se salta la comprobacion de membresia, no
  -- debe creer que archivo algo que no existe. Con la llave de mando tomada
  -- nadie mas la archiva entre esta lectura y el UPDATE de abajo.
  --
  -- CONTRATO PARA LA UI: aqui el segundo toque NO es exito idempotente, al
  -- reves que en alternar_like_publicacion y alternar_membresia_comunidad.
  -- Archivar va detras de una confirmacion y no es un boton de alternar, asi
  -- que el P0002 significa "ya estaba archivada" y se pinta como tal, no como
  -- error rojo.
  SELECT c.nombre, c.is_hidden INTO v_nombre, v_oculta
    FROM communities c
   WHERE c.id = p_community_id AND c.archived_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Esa comunidad no esta disponible.' USING ERRCODE = 'P0002';
  END IF;

  -- Los eventos que faltan por terminar: se toman todas sus filas, por id, y
  -- despues cada una se escribe una sola vez.
  PERFORM 1
     FROM community_events e
    WHERE e.community_id = p_community_id
      AND e.cancelado_at IS NULL
      AND public.comunidad_evento_fin(e.inicia_at, e.termina_at) >= now()
    ORDER BY e.id
      FOR UPDATE;

  FOR v_evento IN
    UPDATE community_events e
       SET cancelado_at = now(),
           updated_at   = now()
     WHERE e.community_id = p_community_id
       AND e.cancelado_at IS NULL
       AND public.comunidad_evento_fin(e.inicia_at, e.termina_at) >= now()
    RETURNING e.id, e.titulo, e.inicia_at, e.oculto_por_moderacion
  LOOP
    CONTINUE WHEN v_oculta OR v_evento.oculto_por_moderacion;
    PERFORM public.comunidad_notifica_varios(
      ARRAY(SELECT r.user_id
              FROM community_event_rsvps r
             WHERE r.event_id = v_evento.id
               AND r.user_id <> v_viewer
               AND NOT (r.user_id = ANY ((SELECT vicino_guard.bloqueados_conmigo())::uuid[]))),
      'comunidad_evento',
      'Evento cancelado en ' || v_nombre,
      v_evento.titulo || ' ('
        || to_char(v_evento.inicia_at AT TIME ZONE INTERVAL '-06:00', 'DD/MM/YYYY, FMHH12:MI a.m.')
        || ') fue cancelado: la comunidad ya no existe.',
      jsonb_build_object('accion', 'cancelado'));
  END LOOP;

  UPDATE communities SET archived_at = now()
   WHERE id = p_community_id AND archived_at IS NULL;

  RETURN jsonb_build_object('id', p_community_id, 'archivada', TRUE);
END;
$function$;

comment on function public.archivar_comunidad(uuid) is
  'Cierre voluntario por el owner con la cuenta activa, o por un admin. Toma las llaves comunidad:mando y comunidad:eventos, cancela los eventos sin cancelar que no han terminado (comunidad_evento_fin >= now()), avisa "cancelado" (comunidad_evento, sin community_id ni event_id: esas paginas dejan de abrir) a quien asiste, con los filtros de cancelar_evento_comunidad, y archiva. Uno oculto por moderacion, o cualquiera de una comunidad oculta, se cancela sin aviso. P0002 si no existe o ya estaba archivada, sin repetir avisos. Archivar libera el nombre en su celda; ocultar por moderacion no. Recuperarla a mano no devuelve sus eventos. No existe borrado de comunidad en v1: un borrado en cascada de un muro entero por un toque accidental no tiene vuelta.';

revoke all on function public.archivar_comunidad(uuid) from public, anon, authenticated;
grant execute on function public.archivar_comunidad(uuid) to authenticated;

-- ===========================================================================
-- 2. mis_solicitudes_union: sin las pendientes de comunidades archivadas u
-- ocultas. No gastan ningun tope vivo (la cuota de 24 h va por el ledger), asi
-- que dejar de ensenarlas no le quita nada a nadie.
-- ===========================================================================
create or replace function public.mis_solicitudes_union()
returns table (
  id uuid, community_id uuid, community_nombre text, status text,
  mensaje text, created_at timestamp with time zone, resolved_at timestamp with time zone
)
language plpgsql
stable security definer
set search_path to 'public'
as $function$
DECLARE v_viewer UUID;
BEGIN
  v_viewer := (SELECT auth.uid());
  IF v_viewer IS NULL THEN RETURN; END IF;

  RETURN QUERY
  SELECT r.id, r.community_id, c.nombre, r.status, r.mensaje, r.created_at, r.resolved_at
    FROM community_join_requests r
    JOIN communities c ON c.id = r.community_id
   WHERE r.user_id = v_viewer
     AND NOT (r.status = 'pendiente' AND (c.archived_at IS NOT NULL OR c.is_hidden))
   ORDER BY r.created_at DESC, r.id DESC
   LIMIT 50;
END;
$function$;

comment on function public.mis_solicitudes_union() is
  'Mis solicitudes de union, pendientes y resueltas, mas recientes primero. Sin las pendientes de una comunidad archivada u oculta: nadie puede responderlas. Sin sesion, cero filas.';

revoke all on function public.mis_solicitudes_union() from public, anon, authenticated;
grant execute on function public.mis_solicitudes_union() to authenticated;

-- ===========================================================================
-- 3. nombrar_moderador_comunidad y quitar_moderador_comunidad: el mismo cuerpo
-- con la guardia de cuenta despues de validar los datos.
-- ===========================================================================
create or replace function public.nombrar_moderador_comunidad(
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
  IF NOT EXISTS (SELECT 1 FROM community_members m
                  WHERE m.community_id = p_community_id AND m.user_id = v_viewer
                    AND m.left_at IS NULL AND m.role = 'owner') THEN
    RAISE EXCEPTION 'Solo quien administra la comunidad puede nombrar moderadores.' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('comunidad:mando:' || p_community_id::text, 0));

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

comment on function public.nombrar_moderador_comunidad(uuid, uuid) is
  'Solo el owner, con la cuenta activa. El nombrado tiene que ser miembro vivo (P0002 si no). Tope moderadores_por_comunidad = 5 (23514) bajo la llave comunidad:mando, y cuota moderadores_24h = 10 nombramientos por quien nombra en el ledger (23514). Idempotente si ya era moderador (no gasta). Avisa al nombrado salvo bloqueo.';

revoke all on function public.nombrar_moderador_comunidad(uuid, uuid) from public, anon, authenticated;
grant execute on function public.nombrar_moderador_comunidad(uuid, uuid) to authenticated;

create or replace function public.quitar_moderador_comunidad(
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
  IF NOT EXISTS (SELECT 1 FROM community_members m
                  WHERE m.community_id = p_community_id AND m.user_id = v_viewer
                    AND m.left_at IS NULL AND m.role = 'owner') THEN
    RAISE EXCEPTION 'Solo quien administra la comunidad puede quitar moderadores.' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('comunidad:mando:' || p_community_id::text, 0));

  SELECT m.role INTO v_rol
    FROM community_members m
   WHERE m.community_id = p_community_id AND m.user_id = p_user_id AND m.left_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Esa persona no es miembro de la comunidad.' USING ERRCODE = 'P0002';
  END IF;
  IF v_rol = 'owner' THEN
    RAISE EXCEPTION 'El mando no se quita desde aqui.' USING ERRCODE = '22023';
  END IF;

  UPDATE community_members SET role = 'member'
   WHERE community_id = p_community_id AND user_id = p_user_id AND left_at IS NULL
     AND role = 'moderator';

  SELECT count(*) INTO v_n
    FROM community_members m
   WHERE m.community_id = p_community_id AND m.left_at IS NULL AND m.role = 'moderator';

  RETURN jsonb_build_object('community_id', p_community_id, 'user_id', p_user_id,
                            'role', 'member', 'moderadores_count', v_n);
END;
$function$;

comment on function public.quitar_moderador_comunidad(uuid, uuid) is
  'Solo el owner, con la cuenta activa. Devuelve a member a un moderador vivo. Idempotente si ya era member; 22023 si es el owner; P0002 si no es miembro.';

revoke all on function public.quitar_moderador_comunidad(uuid, uuid) from public, anon, authenticated;
grant execute on function public.quitar_moderador_comunidad(uuid, uuid) to authenticated;

-- ===========================================================================
-- 4. Comprobaciones: cada funcion con una sola definicion, SECURITY DEFINER, su
-- search_path y solo para authenticated. Si no, VERIFY y no se aplica nada.
-- ===========================================================================
DO $verify$
DECLARE
  f record;
BEGIN
  FOR f IN
    SELECT e.nombre, e.firma, p.oid, p.prosecdef, p.proconfig,
           (SELECT count(*) FROM pg_catalog.pg_proc x
             WHERE x.pronamespace = 'public'::regnamespace AND x.proname = e.nombre) AS definiciones
      FROM (VALUES
        ('archivar_comunidad',          'public.archivar_comunidad(uuid)'),
        ('mis_solicitudes_union',       'public.mis_solicitudes_union()'),
        ('nombrar_moderador_comunidad', 'public.nombrar_moderador_comunidad(uuid, uuid)'),
        ('quitar_moderador_comunidad',  'public.quitar_moderador_comunidad(uuid, uuid)')
      ) AS e(nombre, firma)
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
    IF NOT COALESCE(f.proconfig @> ARRAY['search_path=public'], false) THEN
      RAISE EXCEPTION 'VERIFY: % no tiene search_path=public', f.firma;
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
END;
$verify$;
