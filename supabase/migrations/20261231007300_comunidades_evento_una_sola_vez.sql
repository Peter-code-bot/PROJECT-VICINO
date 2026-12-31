-- Un evento de comunidad no se crea dos veces.
--
-- Si se corta la senal al crearlo, la pagina no sabe si quedo y deja volver a intentarlo. Cada toque creaba otro evento, otro hilo en el
-- muro y otro aviso a cada miembro. Ahora, si esa persona ya creo uno igual en esa comunidad en las ultimas 24 horas (titulo,
-- descripcion, fechas, lugar, cupo, y con o sin foto) y sigue en pie, la base contesta ese: no escribe nada ni gasta los topes. Cambiar
-- cualquier dato si crea otro, y tambien si el primero se cancelo o lo retiro moderacion.
--
-- Se mira con la llave de los eventos de la comunidad ya tomada: dos toques a la vez se forman uno detras de otro.
--
-- ORDEN CON LA WEB: ninguno. La de hoy ya lee event_id, y dice «Evento creado».
--
-- Que NO cambia: lo demas de la funcion, su firma, sus permisos, ni ninguna fila.
--
-- FRENO. La funcion tiene que ser la de 20261223190000 (md5 de su cuerpo sin retornos de carro) o la de este archivo.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261231007300_comunidades_evento_una_sola_vez_rollback.sql
-- Prueba: scripts/test-comunidades-evento-una-sola-vez-sql.ts

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v_cuerpo text;
BEGIN
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_cuerpo FROM pg_catalog.pg_proc p
   WHERE p.oid = to_regprocedure('public.crear_evento_comunidad(uuid,text,timestamptz,text,text,timestamptz,text,double precision,double precision,text,integer)');
  IF v_cuerpo IS NULL OR v_cuerpo NOT IN ('4ca5372dc6caf771184e8a24212626f7', '1f366994f0091a9122c343fbdb23c0ba') THEN
    RAISE EXCEPTION 'eventos: crear_evento_comunidad no es la revisada (%). No se aplica nada.', coalesce(v_cuerpo, 'no existe');
  END IF;
END
$freno$;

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

  -- Otra vez, ya con la llave: archivar_comunidad toma la misma, asi que si gano
  -- el turno, la comunidad ya no esta viva y aqui se ve.
  SELECT c.nombre INTO v_nombre
    FROM public.communities c
   WHERE c.id = p_community_id
     AND c.is_hidden = FALSE
     AND c.archived_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Esa comunidad no esta disponible.' USING ERRCODE = 'P0002';
  END IF;

  -- Se perdio la respuesta y volvio a tocar «Crear evento»: es el mismo, sin otro
  -- hilo ni otro aviso. La foto cuenta solo por si hay: cada intento la sube aparte.
  SELECT e.id, e.post_id INTO v_evento, v_post
    FROM public.community_events e
   WHERE e.community_id = p_community_id
     AND e.creado_por = v_viewer
     AND e.created_at > now() - interval '24 hours'
     AND e.cancelado_at IS NULL
     AND NOT e.oculto_por_moderacion
     AND e.titulo = v_titulo
     AND e.descripcion = v_descripcion
     AND e.inicia_at = p_inicia_at
     AND e.termina_at IS NOT DISTINCT FROM p_termina_at
     AND e.lugar_nombre = v_lugar
     AND e.lugar_direccion IS NOT DISTINCT FROM v_direccion
     AND e.lugar_lat IS NOT DISTINCT FROM p_lugar_lat
     AND e.lugar_lng IS NOT DISTINCT FROM p_lugar_lng
     AND e.cupo IS NOT DISTINCT FROM p_cupo
     AND (e.foto_path IS NULL) = (p_foto_path IS NULL)
   ORDER BY e.created_at
   LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object('event_id', v_evento, 'post_id', v_post);
  END IF;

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

DO $despues$
DECLARE
  v_cuerpo text;
BEGIN
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_cuerpo FROM pg_catalog.pg_proc p
   WHERE p.oid = to_regprocedure('public.crear_evento_comunidad(uuid,text,timestamptz,text,text,timestamptz,text,double precision,double precision,text,integer)')
     AND p.prosecdef AND p.provolatile = 'v' AND p.proconfig = ARRAY['search_path=public']
     AND has_function_privilege('authenticated', p.oid, 'EXECUTE') AND NOT has_function_privilege('anon', p.oid, 'EXECUTE');
  IF v_cuerpo IS DISTINCT FROM '1f366994f0091a9122c343fbdb23c0ba' THEN
    RAISE EXCEPTION 'eventos: crear_evento_comunidad no quedo como se esperaba (%). No se aplica nada.', coalesce(v_cuerpo, 'no existe, o cambiaron sus permisos');
  END IF;
END
$despues$;
