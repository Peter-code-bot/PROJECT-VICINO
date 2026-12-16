-- Interacciones de Inicio, Siguiendo y Tienda pública. La captura arranca apagada.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION actividad_panel_privada.interacciones_codigos() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT ARRAY[
    'inicio_vista', 'inicio_abrir_ficha', 'inicio_guardar', 'inicio_categoria', 'inicio_ir_siguiendo',
    'siguiendo_vista', 'siguiendo_abrir_tienda', 'siguiendo_abrir_ficha', 'siguiendo_ir_inicio',
    'tienda_vista', 'tienda_abrir_ficha', 'tienda_seguir', 'tienda_contactar'
  ];
$$;

-- Asignar clock_timestamp() únicamente tras comprobar que funciona la purga.
CREATE TABLE actividad_panel_privada.interacciones_configuracion (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  captura_en timestamptz
);
INSERT INTO actividad_panel_privada.interacciones_configuracion DEFAULT VALUES;

-- Atestación del operador tras comprobar un día civil completo. Una pausa de
-- captura exige poner captura_en = NULL y asignar un nuevo instante al reanudar.
CREATE TABLE actividad_panel_privada.interacciones_cobertura (
  dia date PRIMARY KEY,
  atestada_en timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (atestada_en >= ((dia + 1)::timestamp AT TIME ZONE 'America/Mexico_City'))
);

CREATE TABLE actividad_panel_privada.interacciones_eventos (
  actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  evento_id uuid NOT NULL,
  sesion_id uuid NOT NULL,
  evento text NOT NULL CHECK (evento = ANY (actividad_panel_privada.interacciones_codigos())),
  publicacion_id uuid REFERENCES public.products_services(id) ON DELETE SET NULL,
  ocurrio_en timestamptz NOT NULL,
  PRIMARY KEY (actor_id, evento_id),
  CHECK (publicacion_id IS NULL OR evento IN ('inicio_abrir_ficha', 'inicio_guardar', 'siguiendo_abrir_ficha', 'tienda_abrir_ficha'))
);
CREATE INDEX interacciones_eventos_tiempo_idx ON actividad_panel_privada.interacciones_eventos (ocurrio_en);
CREATE INDEX interacciones_eventos_actor_tiempo_idx ON actividad_panel_privada.interacciones_eventos (actor_id, ocurrio_en DESC);
CREATE INDEX interacciones_eventos_publicacion_idx ON actividad_panel_privada.interacciones_eventos (publicacion_id)
  WHERE publicacion_id IS NOT NULL;

-- El propietario registra el intervalo [desde, hasta) del consentimiento
-- individual explícito. Eliminar la fila revoca nuevas consultas inmediatamente.
CREATE TABLE actividad_panel_privada.interacciones_autorizaciones (
  usuario_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  desde timestamptz NOT NULL,
  hasta timestamptz NOT NULL,
  CHECK (desde < hasta AND isfinite(desde) AND isfinite(hasta))
);

CREATE TABLE actividad_panel_privada.interacciones_accesos (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  admin_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  usuario_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  consultado_en timestamptz NOT NULL
);
CREATE INDEX interacciones_accesos_tiempo_idx ON actividad_panel_privada.interacciones_accesos (consultado_en);

CREATE VIEW actividad_panel_privada.interacciones_cuentas_externas AS
  SELECT p.id FROM public.profiles p
  JOIN auth.users u ON u.id = p.id
  WHERE p.is_hidden IS FALSE AND u.is_anonymous IS FALSE
    AND (u.email_confirmed_at IS NOT NULL OR u.phone_confirmed_at IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM public.cuentas_internas i WHERE i.user_id = p.id);

ALTER TABLE actividad_panel_privada.interacciones_configuracion ENABLE ROW LEVEL SECURITY;
ALTER TABLE actividad_panel_privada.interacciones_cobertura ENABLE ROW LEVEL SECURITY;
ALTER TABLE actividad_panel_privada.interacciones_eventos ENABLE ROW LEVEL SECURITY;
ALTER TABLE actividad_panel_privada.interacciones_autorizaciones ENABLE ROW LEVEL SECURITY;
ALTER TABLE actividad_panel_privada.interacciones_accesos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON actividad_panel_privada.interacciones_configuracion, actividad_panel_privada.interacciones_cobertura,
  actividad_panel_privada.interacciones_eventos, actividad_panel_privada.interacciones_autorizaciones,
  actividad_panel_privada.interacciones_accesos, actividad_panel_privada.interacciones_cuentas_externas
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.registrar_interaccion_panel(
  p_sesion_id uuid, p_evento_id uuid, p_evento text, p_publicacion_id uuid DEFAULT NULL
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  actor uuid := auth.uid();
  instante timestamptz;
  captura timestamptz;
  previa actividad_panel_privada.interacciones_eventos%ROWTYPE;
BEGIN
  IF actor IS NULL OR auth.jwt()->>'is_anonymous' = 'true' OR p_sesion_id IS NULL OR p_evento_id IS NULL
    OR p_evento IS NULL OR NOT (p_evento = ANY (actividad_panel_privada.interacciones_codigos()))
    OR (p_publicacion_id IS NOT NULL AND p_evento NOT IN ('inicio_abrir_ficha', 'inicio_guardar', 'siguiendo_abrir_ficha', 'tienda_abrir_ficha')) THEN
    RETURN false;
  END IF;

  SELECT captura_en INTO captura FROM actividad_panel_privada.interacciones_configuracion WHERE id FOR SHARE;
  IF captura IS NULL OR captura > statement_timestamp()
    OR NOT EXISTS (SELECT 1 FROM actividad_panel_privada.interacciones_cuentas_externas WHERE id = actor) THEN
    RETURN false;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('panel:interacciones:' || actor::text, 0));
  SELECT * INTO previa FROM actividad_panel_privada.interacciones_eventos WHERE actor_id = actor AND evento_id = p_evento_id;
  IF FOUND THEN
    RETURN previa.sesion_id = p_sesion_id AND previa.evento = p_evento
      AND previa.publicacion_id IS NOT DISTINCT FROM p_publicacion_id;
  END IF;

  instante := clock_timestamp();
  IF (SELECT count(*) FROM actividad_panel_privada.interacciones_eventos
      WHERE actor_id = actor AND ocurrio_en >= instante - interval '1 hour') >= 240 THEN
    RETURN false;
  END IF;
  IF p_publicacion_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.products_services producto
    JOIN public.profiles vendedor ON vendedor.id = producto.creador_id
    WHERE producto.id = p_publicacion_id AND producto.estatus = 'disponible'
      AND producto.is_hidden IS FALSE AND vendedor.is_hidden IS FALSE
      AND NOT EXISTS (SELECT 1 FROM public.user_blocks b
        WHERE (b.blocker_id, b.blocked_id) IN ((actor, vendedor.id), (vendedor.id, actor)))
  ) THEN
    RETURN false;
  END IF;

  INSERT INTO actividad_panel_privada.interacciones_eventos
    (actor_id, evento_id, sesion_id, evento, publicacion_id, ocurrio_en)
    VALUES (actor, p_evento_id, p_sesion_id, p_evento, p_publicacion_id, instante);
  RETURN true;
END;
$$;

CREATE FUNCTION public.obtener_interacciones_panel() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  fin date := date_trunc('week', statement_timestamp() AT TIME ZONE 'America/Mexico_City')::date;
  inicio date := fin - 7;
  desde timestamptz := inicio::timestamp AT TIME ZONE 'America/Mexico_City';
  hasta timestamptz := fin::timestamp AT TIME ZONE 'America/Mexico_City';
  captura timestamptz;
  filas jsonb;
  pantallas jsonb;
BEGIN
  IF NOT actividad_panel_privada.es_admin_aal2() THEN
    RAISE EXCEPTION 'No autorizado' USING ERRCODE = '42501';
  END IF;
  SELECT captura_en INTO captura FROM actividad_panel_privada.interacciones_configuracion WHERE id;
  IF captura IS NULL OR captura >= hasta THEN
    RETURN jsonb_build_object('estado', 'sin_medicion');
  END IF;
  IF captura > desde OR (SELECT count(*) FROM actividad_panel_privada.interacciones_cobertura c
      WHERE c.dia >= inicio AND c.dia < fin AND c.atestada_en <= statement_timestamp()) <> 7 THEN
    RETURN jsonb_build_object('estado', 'cobertura_parcial');
  END IF;

  WITH externas AS MATERIALIZED (SELECT id FROM actividad_panel_privada.interacciones_cuentas_externas),
    poblacion AS (SELECT count(*) AS cantidad FROM externas),
    hechos AS MATERIALIZED (
      SELECT e.evento, split_part(e.evento, '_', 1) AS pantalla, e.actor_id, e.sesion_id
      FROM actividad_panel_privada.interacciones_eventos e JOIN externas x ON x.id = e.actor_id
      WHERE e.ocurrio_en >= desde AND e.ocurrio_en < hasta
    ), totales AS (
      SELECT evento, count(DISTINCT actor_id) AS personas,
        count(DISTINCT (actor_id, sesion_id)) AS sesiones, count(*) AS pulsaciones
      FROM hechos GROUP BY evento
    ), totales_pantalla AS (
      SELECT pantalla, count(DISTINCT actor_id) AS personas,
        count(DISTINCT (actor_id, sesion_id)) AS sesiones, count(*) AS pulsaciones
      FROM hechos WHERE right(evento, 6) <> '_vista' GROUP BY pantalla
    ), pantallas_publicables AS (
      SELECT codigo.pantalla, codigo.orden,
        actividad_panel_privada.conteo_publicable(coalesce(t.personas, 0), p.cantidad) AS personas,
        coalesce(t.sesiones, 0) AS sesiones, coalesce(t.pulsaciones, 0) AS pulsaciones
      FROM unnest(ARRAY['inicio', 'siguiendo', 'tienda']) WITH ORDINALITY AS codigo(pantalla, orden)
      CROSS JOIN poblacion p LEFT JOIN totales_pantalla t ON t.pantalla = codigo.pantalla
    ), eventos_publicables AS (
      SELECT codigo.evento, codigo.orden,
        CASE WHEN right(codigo.evento, 6) <> '_vista' AND pp.personas IS NOT NULL AND (
          pp.personas - coalesce(t.personas, 0) BETWEEN 1 AND 4
          OR pp.sesiones - coalesce(t.sesiones, 0) BETWEEN 1 AND 4
          OR pp.pulsaciones - coalesce(t.pulsaciones, 0) BETWEEN 1 AND 4
        ) THEN NULL
        ELSE actividad_panel_privada.conteo_publicable(coalesce(t.personas, 0), p.cantidad) END AS personas,
        coalesce(t.sesiones, 0) AS sesiones, coalesce(t.pulsaciones, 0) AS pulsaciones
      FROM unnest(actividad_panel_privada.interacciones_codigos()) WITH ORDINALITY AS codigo(evento, orden)
      CROSS JOIN poblacion p LEFT JOIN totales t ON t.evento = codigo.evento
      JOIN pantallas_publicables pp ON pp.pantalla = split_part(codigo.evento, '_', 1)
    )
  SELECT (SELECT jsonb_agg(jsonb_build_object('evento', evento, 'personas', personas,
      'sesiones', CASE WHEN personas IS NOT NULL THEN sesiones END,
      'pulsaciones', CASE WHEN personas IS NOT NULL THEN pulsaciones END) ORDER BY orden)
    FROM eventos_publicables),
    (SELECT jsonb_agg(jsonb_build_object('pantalla', pantalla, 'personas', personas,
      'sesiones', CASE WHEN personas IS NOT NULL THEN sesiones END,
      'pulsaciones', CASE WHEN personas IS NOT NULL THEN pulsaciones END) ORDER BY orden)
    FROM pantallas_publicables)
    INTO filas, pantallas;
  RETURN jsonb_build_object('estado', 'disponible', 'inicio', to_char(inicio, 'YYYY-MM-DD'),
    'fin', to_char(fin, 'YYYY-MM-DD'), 'filas', filas, 'pantallas', pantallas);
END;
$$;

CREATE FUNCTION public.obtener_sesiones_cuenta_panel(p_usuario text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  usuario text;
  permiso actividad_panel_privada.interacciones_autorizaciones%ROWTYPE;
  instante timestamptz := statement_timestamp();
  eventos jsonb;
BEGIN
  IF NOT actividad_panel_privada.es_admin_aal2() OR (auth.jwt()->>'aal') IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'No autorizado' USING ERRCODE = '42501';
  END IF;
  usuario := regexp_replace(btrim(coalesce(p_usuario, '')), '^@', '');
  IF usuario !~ '^[A-Za-z0-9_]{3,30}$' THEN
    RETURN jsonb_build_object('estado', 'sin_autorizacion');
  END IF;

  SELECT a.* INTO permiso FROM actividad_panel_privada.interacciones_autorizaciones a
  JOIN public.profiles p ON p.id = a.usuario_id
  JOIN actividad_panel_privada.interacciones_cuentas_externas c ON c.id = a.usuario_id
  WHERE lower(p.username) = lower(usuario) AND a.desde <= instante AND instante < a.hasta
  FOR SHARE OF a;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('estado', 'sin_autorizacion');
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object('sesion_id', e.sesion_id, 'evento', e.evento,
    'ocurrio_en', e.ocurrio_en, 'publicacion_id', e.publicacion_id) ORDER BY e.ocurrio_en DESC, e.evento_id DESC), '[]')
    INTO eventos FROM (
      SELECT sesion_id, evento, ocurrio_en, publicacion_id, evento_id
      FROM actividad_panel_privada.interacciones_eventos
      WHERE actor_id = permiso.usuario_id AND ocurrio_en >= greatest(permiso.desde, instante - interval '21 days')
        AND ocurrio_en <= instante AND ocurrio_en < permiso.hasta
      ORDER BY ocurrio_en DESC, evento_id DESC LIMIT 150
    ) e;
  INSERT INTO actividad_panel_privada.interacciones_accesos (admin_id, usuario_id, consultado_en)
    VALUES (auth.uid(), permiso.usuario_id, instante);
  RETURN jsonb_build_object('estado', 'disponible', 'eventos', eventos);
END;
$$;

CREATE FUNCTION actividad_panel_privada.interacciones_purgar() RETURNS void
LANGUAGE sql SET search_path = '' AS $$
  DELETE FROM actividad_panel_privada.interacciones_eventos WHERE ocurrio_en < statement_timestamp() - interval '21 days';
  DELETE FROM actividad_panel_privada.interacciones_accesos WHERE consultado_en < statement_timestamp() - interval '21 days';
  DELETE FROM actividad_panel_privada.interacciones_autorizaciones WHERE hasta < statement_timestamp() - interval '21 days';
  DELETE FROM actividad_panel_privada.interacciones_cobertura
    WHERE dia < (statement_timestamp() AT TIME ZONE 'America/Mexico_City')::date - 21;
$$;

REVOKE ALL ON FUNCTION actividad_panel_privada.interacciones_codigos(), actividad_panel_privada.interacciones_purgar(),
  public.registrar_interaccion_panel(uuid, uuid, text, uuid), public.obtener_interacciones_panel(),
  public.obtener_sesiones_cuenta_panel(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.registrar_interaccion_panel(uuid, uuid, text, uuid),
  public.obtener_interacciones_panel(), public.obtener_sesiones_cuenta_panel(text) TO authenticated;

-- En entornos sin pg_cron la captura permanece apagada hasta disponer de purga.
DO $$
BEGIN
  IF to_regprocedure('cron.schedule(text,text,text)') IS NOT NULL THEN
    PERFORM cron.schedule('vicino-purgar-interacciones-panel', '47 * * * *',
      'SELECT actividad_panel_privada.interacciones_purgar()');
  END IF;
END;
$$;
COMMIT;
