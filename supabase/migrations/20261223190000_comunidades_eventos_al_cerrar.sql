-- ===========================================================================
-- Comunidades: tres remates de los eventos cuando algo se cierra.
--
-- QUE CAMBIA, sin tocar tablas, columnas, policies ni filas:
--   1. crear_evento_comunidad vuelve a mirar que la comunidad siga viva cuando ya
--      tiene la llave comunidad:eventos:<comunidad>. archivar_comunidad toma la
--      misma: si gano el turno, crear contesta que la comunidad no esta
--      disponible. Antes ese evento quedaba sin cancelar y mandaba su aviso de
--      evento nuevo (el residuo conocido de 20261222235000).
--   2. editar_evento_comunidad sigue la misma regla que leer: el evento que
--      moderacion retiro no abre, y tampoco se edita. Contesta como con uno que no
--      existe. Cancelarlo sigue igual. Se quitan las dos condiciones que con eso
--      ya no pueden darse.
--   3. archivar_comunidad ("Eliminar comunidad" en la app) manda un solo aviso a
--      cada persona, con todos los eventos a los que iba. Antes, uno por evento. A
--      quien iba a uno solo le llega el mismo texto de antes.
--
-- LO QUE NO CUBRE. Ocultar una comunidad por moderacion no toma la llave: un evento
-- creado en ese mismo instante puede quedarse en la comunidad oculta, donde nadie lo
-- ve, y mandar su aviso de evento nuevo.
--
-- ORDEN. No depende de la web: ninguna firma, permiso ni respuesta cambia, y los dos
-- errores ya existian.
--
-- FRENO. Antes de cambiar nada comprueba que las tres funciones vivas son las de sus
-- migraciones (md5 del cuerpo, sin \r). Si alguna es otra, se detiene sin aplicar
-- nada y hay que rehacer el cambio sobre la definicion viva.
--
-- Reversion: docs/rollback/20261223190000_comunidades_eventos_al_cerrar_rollback.sql
-- ===========================================================================

DO $freno$
DECLARE
  f record;
BEGIN
  FOR f IN
    SELECT e.nombre, e.firma, e.esperado, p.oid, p.prosecdef,
           md5(replace(p.prosrc, chr(13) || chr(10), chr(10))) AS vivo,
           (SELECT count(*) FROM pg_catalog.pg_proc x
             WHERE x.pronamespace = 'public'::regnamespace AND x.proname = e.nombre) AS definiciones
      FROM (VALUES
        ('crear_evento_comunidad',
         'public.crear_evento_comunidad(uuid, text, timestamptz, text, text, timestamptz, text, double precision, double precision, text, integer)',
         'dfd4da775971949df0b6e1142fe9a132'),
        ('editar_evento_comunidad',
         'public.editar_evento_comunidad(uuid, text, timestamptz, text, text, timestamptz, text, double precision, double precision, text, integer)',
         'b039caec92c3c8830d67a32848e64f55'),
        ('archivar_comunidad',
         'public.archivar_comunidad(uuid)',
         '460de2a042339552f3241449beeda3a5')
      ) AS e(nombre, firma, esperado)
      LEFT JOIN pg_catalog.pg_proc p ON p.oid = to_regprocedure(e.firma)
  LOOP
    IF f.definiciones <> 1 THEN
      RAISE EXCEPTION 'FRENO: public.% tiene % definiciones y debe tener una. No se aplica nada.', f.nombre, f.definiciones;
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
-- 1. crear_evento_comunidad: la comunidad sigue viva, tambien con la llave tomada.
-- ===========================================================================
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
  'El mando (owner o moderador) crea un evento y recibe {event_id, post_id}. Exige sesion, cuenta no suspendida, mando y comunidad viva. Recorta titulo, descripcion, lugar y direccion antes de validarlos y los guarda recortados (direccion en blanco = NULL): titulo y lugar de 3 a 120, descripcion hasta 2000, direccion hasta 200, inicio futuro y a lo mas a 365 dias, fin opcional despues del inicio y a lo mas 14 dias despues, coordenadas las dos o ninguna y en rango, foto bajo <community_id>/<quien crea>/ (community_post_imagenes_validas) y cupo de 1 a 100000. Con la llave comunidad:eventos:<comunidad> vuelve a mirar que la comunidad siga viva (archivar_comunidad toma la misma) y aplica los topes eventos_24h (creados en 24 h, cancelados incluidos) y eventos_proximos (sin cancelar ni terminar; los ocultos por moderacion cuentan). Inserta el hilo (publicacion de quien crea, cuerpo = titulo, sin imagenes, sin cuota) y el evento, y avisa "nuevo" (comunidad_evento) a los miembros activos menos quien lo crea y quien tenga bloqueo con quien lo crea.';

revoke all on function public.crear_evento_comunidad(uuid, text, timestamptz, text, text, timestamptz, text, double precision, double precision, text, integer) from public, anon, authenticated;
grant execute on function public.crear_evento_comunidad(uuid, text, timestamptz, text, text, timestamptz, text, double precision, double precision, text, integer) to authenticated;

-- ===========================================================================
-- 2. editar_evento_comunidad: un evento retirado por moderacion no se edita.
-- ===========================================================================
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
  -- La misma regla que leer: el que moderacion retiro no abre, y tampoco se edita.
  IF NOT FOUND OR v_evento.oculto_por_moderacion THEN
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
  -- escritura: cambio la fecha, la hora o el lugar y paso la hora desde el
  -- ultimo.
  IF (p_inicia_at  IS DISTINCT FROM v_evento.inicia_at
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

  -- El hilo. Sin hilo, uno nuevo; si sigue el que se bloqueo arriba y la
  -- moderacion no lo oculto, el titulo nuevo. Con la llave tomada, post_id solo
  -- pudo pasar a NULL desde que se leyo.
  v_post := v_evento.post_id;
  IF v_post IS NULL THEN
    INSERT INTO public.community_posts (community_id, author_id, cuerpo)
    VALUES (v_comunidad, v_viewer, v_titulo)
    RETURNING id INTO v_post;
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
  'El mando (owner o moderador) corrige un evento y recibe {aviso_cambio, post_id}. Reemplaza todo: lo que no se manda queda vacio. Exige sesion, cuenta no suspendida, el evento (P0002 si no existe), mando y comunidad viva. Toma la llave comunidad:mando:<comunidad> antes de la fila del evento (FOR UPDATE) y, si cambia el titulo, bloquea antes la publicacion del hilo (FOR NO KEY UPDATE); no toma comunidad:eventos:<comunidad>. No edita un evento oculto por moderacion (P0002, como uno que no existe), uno cancelado ni uno terminado. Valida como crear_evento_comunidad, con el texto recortado, salvo que el inicio solo tiene que ser futuro si cambia y la foto solo se valida si cambia; el cupo no baja de asistentes_count. Si cambia el titulo reescribe el cuerpo del hilo, salvo con el hilo oculto por moderacion (is_hidden, leido con la publicacion bloqueada). Si el evento se quedo sin hilo abre uno nuevo de quien edita (directo, sin cuota). Avisa "cambio" (comunidad_evento) a quien asiste, menos quien edita y quien tenga bloqueo con quien edita, si cambio el inicio, el fin o el lugar y ultimo_aviso_cambio_at es NULL o tiene mas de aviso_cambio_minutos; lo mueve solo si salio algun aviso. aviso_cambio dice si salio. Escribe la fila del evento una sola vez, con ultimo_aviso_cambio_at en esa misma escritura: una segunda volveria a correr todas sus FK (RI_FKey_fk_upd_check_required) con la fila ya tomada.';

revoke all on function public.editar_evento_comunidad(uuid, text, timestamptz, text, text, timestamptz, text, double precision, double precision, text, integer) from public, anon, authenticated;
grant execute on function public.editar_evento_comunidad(uuid, text, timestamptz, text, text, timestamptz, text, double precision, double precision, text, integer) to authenticated;

-- ===========================================================================
-- 3. archivar_comunidad: un solo aviso por persona.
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
  v_aviso  RECORD;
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
  -- despues cada una se escribe una sola vez. Un solo aviso por persona, con
  -- todos los eventos a los que iba; quienes iban a los mismos salen juntos.
  PERFORM 1
     FROM community_events e
    WHERE e.community_id = p_community_id
      AND e.cancelado_at IS NULL
      AND public.comunidad_evento_fin(e.inicia_at, e.termina_at) >= now()
    ORDER BY e.id
      FOR UPDATE;

  FOR v_aviso IN
    WITH cancelados AS (
      UPDATE community_events e
         SET cancelado_at = now(),
             updated_at   = now()
       WHERE e.community_id = p_community_id
         AND e.cancelado_at IS NULL
         AND public.comunidad_evento_fin(e.inicia_at, e.termina_at) >= now()
      RETURNING e.id, e.inicia_at, e.oculto_por_moderacion,
                e.titulo || ' ('
                  || to_char(e.inicia_at AT TIME ZONE INTERVAL '-06:00', 'DD/MM/YYYY, FMHH12:MI a.m.')
                  || ')' AS cual
    ), por_persona AS (
      SELECT r.user_id, count(*) AS cuantos,
             string_agg(c.cual, ', ' ORDER BY c.inicia_at, c.id) AS cuales
        FROM cancelados c
        JOIN community_event_rsvps r ON r.event_id = c.id
       WHERE NOT v_oculta
         AND NOT c.oculto_por_moderacion
         AND r.user_id <> v_viewer
         AND NOT (r.user_id = ANY ((SELECT vicino_guard.bloqueados_conmigo())::uuid[]))
       GROUP BY r.user_id
    )
    SELECT p.cuantos, p.cuales, array_agg(p.user_id) AS personas
      FROM por_persona p
     GROUP BY p.cuantos, p.cuales
  LOOP
    PERFORM public.comunidad_notifica_varios(
      v_aviso.personas,
      'comunidad_evento',
      CASE WHEN v_aviso.cuantos = 1 THEN 'Evento cancelado en ' ELSE 'Eventos cancelados en ' END || v_nombre,
      CASE WHEN v_aviso.cuantos = 1
           THEN v_aviso.cuales || ' fue cancelado: la comunidad ya no existe.'
           ELSE 'Se cancelaron ' || v_aviso.cuantos || ' eventos a los que ibas: ' || v_aviso.cuales
                  || '. La comunidad ya no existe.'
      END,
      jsonb_build_object('accion', 'cancelado'));
  END LOOP;

  UPDATE communities SET archived_at = now()
   WHERE id = p_community_id AND archived_at IS NULL;

  RETURN jsonb_build_object('id', p_community_id, 'archivada', TRUE);
END;
$function$;

comment on function public.archivar_comunidad(uuid) is
  'Cierre voluntario por el owner con la cuenta activa, o por un admin. Toma las llaves comunidad:mando y comunidad:eventos, cancela los eventos sin cancelar que no han terminado (comunidad_evento_fin >= now()), avisa "cancelado" (comunidad_evento, sin community_id ni event_id: esas paginas dejan de abrir) a quien asiste, con los filtros de cancelar_evento_comunidad y un solo aviso por persona con todos los eventos a los que iba, y archiva. Uno oculto por moderacion, o cualquiera de una comunidad oculta, se cancela sin aviso. P0002 si no existe o ya estaba archivada, sin repetir avisos. Archivar libera el nombre en su celda; ocultar por moderacion no. Recuperarla a mano no devuelve sus eventos. No existe borrado de comunidad en v1: un borrado en cascada de un muro entero por un toque accidental no tiene vuelta.';

revoke all on function public.archivar_comunidad(uuid) from public, anon, authenticated;
grant execute on function public.archivar_comunidad(uuid) to authenticated;

-- ===========================================================================
-- Comprobaciones: cada funcion con una sola definicion, SECURITY DEFINER, su
-- search_path y solo para authenticated. Si no, VERIFY y no se aplica nada.
-- ===========================================================================
DO $verify$
DECLARE
  f record;
BEGIN
  FOR f IN
    SELECT e.nombre, e.firma, e.config, p.oid, p.prosecdef, p.proconfig,
           (SELECT count(*) FROM pg_catalog.pg_proc x
             WHERE x.pronamespace = 'public'::regnamespace AND x.proname = e.nombre) AS definiciones
      FROM (VALUES
        ('crear_evento_comunidad',
         'public.crear_evento_comunidad(uuid, text, timestamptz, text, text, timestamptz, text, double precision, double precision, text, integer)',
         'search_path=public'),
        ('editar_evento_comunidad',
         'public.editar_evento_comunidad(uuid, text, timestamptz, text, text, timestamptz, text, double precision, double precision, text, integer)',
         'search_path=""'),
        ('archivar_comunidad',
         'public.archivar_comunidad(uuid)',
         'search_path=public')
      ) AS e(nombre, firma, config)
      LEFT JOIN pg_catalog.pg_proc p ON p.oid = to_regprocedure(e.firma)
  LOOP
    IF f.definiciones <> 1 THEN
      RAISE EXCEPTION 'VERIFY: public.% tiene % definiciones y debe tener una', f.nombre, f.definiciones;
    END IF;
    IF f.oid IS NULL THEN
      RAISE EXCEPTION 'VERIFY: falta %', f.firma;
    END IF;
    IF NOT f.prosecdef THEN
      RAISE EXCEPTION 'VERIFY: % no es SECURITY DEFINER', f.firma;
    END IF;
    IF NOT COALESCE(f.config = ANY (f.proconfig), false) THEN
      RAISE EXCEPTION 'VERIFY: % no tiene %', f.firma, f.config;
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
