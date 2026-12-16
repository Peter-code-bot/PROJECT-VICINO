-- Medición por sección para el último día civil completo de Ciudad de México.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE actividad_panel_privada.interacciones_configuracion
  ADD COLUMN IF NOT EXISTS secciones_desde timestamptz NOT NULL DEFAULT clock_timestamp();

-- El operador registra aquí una oposición recibida por el canal del aviso de privacidad.
CREATE TABLE IF NOT EXISTS actividad_panel_privada.interacciones_exclusiones (
  usuario_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE
);
ALTER TABLE actividad_panel_privada.interacciones_exclusiones ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON actividad_panel_privada.interacciones_exclusiones FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE VIEW actividad_panel_privada.interacciones_cuentas_externas AS
  SELECT p.id FROM public.profiles p
  JOIN auth.users u ON u.id = p.id
  WHERE p.is_hidden IS FALSE AND u.is_anonymous IS FALSE
    AND (u.email_confirmed_at IS NOT NULL OR u.phone_confirmed_at IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM public.cuentas_internas i WHERE i.user_id = p.id)
    AND NOT EXISTS (SELECT 1 FROM actividad_panel_privada.interacciones_exclusiones e WHERE e.usuario_id = p.id);

CREATE OR REPLACE FUNCTION public.puede_capturar_interacciones_panel() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT auth.jwt()->>'is_anonymous' IS DISTINCT FROM 'true'
    AND EXISTS (SELECT 1 FROM actividad_panel_privada.interacciones_cuentas_externas WHERE id = auth.uid())
    AND EXISTS (
      SELECT 1 FROM actividad_panel_privada.interacciones_configuracion
      WHERE id AND captura_en <= statement_timestamp()
    );
$$;
REVOKE ALL ON FUNCTION public.puede_capturar_interacciones_panel() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.puede_capturar_interacciones_panel() TO authenticated;

CREATE OR REPLACE FUNCTION actividad_panel_privada.interacciones_evento_valido(codigo text) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT SET search_path = '' AS $$
  SELECT codigo = ANY (actividad_panel_privada.interacciones_codigos())
    OR codigo = 'publicar:publicacion_creada'
    OR codigo COLLATE "C" ~ '\A(inicio|siguiendo|tienda|ficha|buscar|solicitudes|comunidades|chat|publicar|ventas|perfil|mapa|favoritos|actividad|configuracion|otras):(vista|menu|publicar|comprar|mensaje|enviar_mensaje|publicar_solicitud|publicar_comunidad|guardar|compartir|cerrar|filtro|seguir|(boton|enlace|control)_[0-9a-f]{8})\Z';
$$;

CREATE OR REPLACE FUNCTION actividad_panel_privada.interacciones_evento_admite_publicacion(codigo text) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT SET search_path = '' AS $$
  SELECT codigo IN ('inicio_abrir_ficha', 'inicio_guardar', 'siguiendo_abrir_ficha', 'tienda_abrir_ficha',
    'publicar:publicacion_creada')
    OR split_part(codigo, ':', 1) IN ('ficha', 'tienda', 'inicio', 'siguiendo');
$$;

ALTER TABLE actividad_panel_privada.interacciones_eventos
  DROP CONSTRAINT IF EXISTS interacciones_eventos_evento_check,
  DROP CONSTRAINT IF EXISTS interacciones_eventos_check,
  ADD CONSTRAINT interacciones_eventos_evento_check CHECK (
    actividad_panel_privada.interacciones_evento_valido(evento)),
  ADD CONSTRAINT interacciones_eventos_check CHECK (
    publicacion_id IS NULL OR actividad_panel_privada.interacciones_evento_admite_publicacion(evento));

CREATE OR REPLACE FUNCTION public.obtener_interacciones_secciones_panel() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  fin date := (statement_timestamp() AT TIME ZONE 'America/Mexico_City')::date;
  inicio date := fin - 1;
  desde timestamptz := inicio::timestamp AT TIME ZONE 'America/Mexico_City';
  hasta timestamptz := fin::timestamp AT TIME ZONE 'America/Mexico_City';
  captura timestamptz;
  secciones jsonb;
BEGIN
  IF NOT actividad_panel_privada.es_admin_aal2() THEN
    RAISE EXCEPTION 'No autorizado' USING ERRCODE = '42501';
  END IF;
  SELECT CASE WHEN captura_en IS NOT NULL THEN greatest(captura_en, secciones_desde) END
    INTO captura FROM actividad_panel_privada.interacciones_configuracion WHERE id;
  IF captura IS NULL OR captura > statement_timestamp() THEN
    RETURN jsonb_build_object('estado', 'sin_medicion');
  END IF;
  IF captura > desde THEN
    RETURN jsonb_build_object('estado', 'recopilando', 'desde', captura);
  END IF;

  WITH externas AS MATERIALIZED (
    SELECT id FROM actividad_panel_privada.interacciones_cuentas_externas
  ), poblacion AS (
    SELECT count(*) AS cantidad FROM externas
  ), hechos AS MATERIALIZED (
    SELECT e.evento, split_part(replace(e.evento, ':', '_'), '_', 1) AS seccion,
      right(e.evento, 6) IN ('_vista', ':vista') AS vista, e.actor_id, e.sesion_id,
      date_trunc('hour', e.ocurrio_en, 'America/Mexico_City') AS hora
    FROM actividad_panel_privada.interacciones_eventos e
    JOIN externas x ON x.id = e.actor_id
    WHERE e.ocurrio_en >= desde AND e.ocurrio_en < hasta
  ), totales AS (
    SELECT seccion, evento, vista, count(DISTINCT actor_id) AS personas,
      count(DISTINCT (actor_id, sesion_id)) AS sesiones, count(*) AS pulsaciones, max(hora) AS ultima_hora
    FROM hechos GROUP BY seccion, evento, vista
  ), filas AS MATERIALIZED (
    SELECT t.*,
      actividad_panel_privada.conteo_publicable(t.personas, p.cantidad) IS NOT NULL AS publicable
    FROM totales t CROSS JOIN poblacion p
  ), horas AS (
    SELECT f.evento,
      count(DISTINCT h.actor_id) FILTER (WHERE h.hora = f.ultima_hora) AS personas_ultima,
      count(DISTINCT h.actor_id) FILTER (WHERE h.hora <> f.ultima_hora) AS personas_anteriores
    FROM filas f JOIN hechos h ON h.evento = f.evento
    WHERE f.publicable GROUP BY f.evento
  ), celdas_hora AS (
    SELECT h.evento, h.hora, count(*) AS pulsaciones, count(DISTINCT h.actor_id) AS personas
    FROM hechos h JOIN filas f ON f.evento = h.evento
    WHERE f.publicable AND NOT f.vista GROUP BY h.evento, h.hora
  ), horarios AS (
    SELECT c.evento,
      CASE WHEN bool_and(c.personas >= 5 AND f.personas - c.personas NOT BETWEEN 1 AND 4)
        THEN jsonb_agg(jsonb_build_object('hora', c.hora, 'pulsaciones', c.pulsaciones) ORDER BY c.hora)
      END AS horas
    FROM celdas_hora c JOIN filas f ON f.evento = c.evento GROUP BY c.evento
  ), personas_seccion AS (
    SELECT seccion, count(DISTINCT actor_id) AS personas
    FROM hechos WHERE NOT vista GROUP BY seccion
  ), secciones_observadas AS (
    SELECT f.seccion, CASE
      -- Ocultar el total si algún click observado es privado o deja un complemento pequeño.
      WHEN bool_and(f.publicable AND s.personas - f.personas NOT BETWEEN 1 AND 4) FILTER (WHERE NOT f.vista)
        THEN actividad_panel_privada.conteo_publicable(s.personas, p.cantidad)
      END AS personas,
      jsonb_agg(jsonb_build_object('evento', f.evento, 'personas', f.personas, 'sesiones', f.sesiones,
        'pulsaciones', CASE WHEN NOT f.vista THEN f.pulsaciones END,
        'ultima_hora', CASE WHEN h.personas_ultima >= 5
          AND h.personas_anteriores NOT BETWEEN 1 AND 4 AND f.personas - h.personas_ultima NOT BETWEEN 1 AND 4
          THEN f.ultima_hora END, 'horas', a.horas) ORDER BY f.evento)
        FILTER (WHERE f.publicable) AS filas
    FROM filas f CROSS JOIN poblacion p
    LEFT JOIN personas_seccion s ON s.seccion = f.seccion
    LEFT JOIN horas h ON h.evento = f.evento
    LEFT JOIN horarios a ON a.evento = f.evento
    GROUP BY f.seccion, s.personas, p.cantidad
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('seccion', seccion, 'personas', personas, 'filas', filas)
    ORDER BY seccion), '[]') INTO secciones
  FROM secciones_observadas WHERE filas IS NOT NULL;

  RETURN jsonb_build_object('estado', 'disponible', 'desde', to_char(inicio, 'YYYY-MM-DD'),
    'hasta', to_char(fin, 'YYYY-MM-DD'), 'secciones', secciones);
END;
$$;

REVOKE ALL ON FUNCTION actividad_panel_privada.interacciones_evento_valido(text),
  actividad_panel_privada.interacciones_evento_admite_publicacion(text),
  public.obtener_interacciones_secciones_panel() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.obtener_interacciones_secciones_panel() TO authenticated;

-- Los RPC existentes mantienen sus firmas y privilegios.

CREATE OR REPLACE FUNCTION public.registrar_interaccion_panel(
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
    OR p_evento IS NULL OR NOT actividad_panel_privada.interacciones_evento_valido(p_evento)
    OR (p_evento = 'publicar:publicacion_creada'
      AND (p_publicacion_id IS NULL OR p_evento_id <> p_publicacion_id))
    OR (p_publicacion_id IS NOT NULL
      AND NOT actividad_panel_privada.interacciones_evento_admite_publicacion(p_evento)) THEN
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
  -- El umbral limita las escrituras por cuenta incluso en sesiones con muchos controles.
  IF EXISTS (SELECT 1 FROM actividad_panel_privada.interacciones_eventos
      WHERE actor_id = actor AND ocurrio_en >= instante - interval '1 hour'
      ORDER BY ocurrio_en DESC OFFSET 1199 LIMIT 1) THEN
    RETURN false;
  END IF;
  IF p_publicacion_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.products_services producto
    JOIN public.profiles vendedor ON vendedor.id = producto.creador_id
    WHERE producto.id = p_publicacion_id AND producto.estatus = 'disponible'
      AND producto.is_hidden IS FALSE AND vendedor.is_hidden IS FALSE
      AND (p_evento <> 'publicar:publicacion_creada' OR (
        producto.creador_id = actor AND producto.created_at BETWEEN instante - interval '5 minutes' AND instante
      ))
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

CREATE OR REPLACE FUNCTION public.obtener_interacciones_panel() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  fin date := date_trunc('week', statement_timestamp() AT TIME ZONE 'America/Mexico_City')::date;
  inicio date := fin - 7;
  desde timestamptz := inicio::timestamp AT TIME ZONE 'America/Mexico_City';
  hasta timestamptz := fin::timestamp AT TIME ZONE 'America/Mexico_City';
  captura timestamptz;
  corte timestamptz;
  filas jsonb;
  pantallas jsonb;
BEGIN
  IF NOT actividad_panel_privada.es_admin_aal2() THEN
    RAISE EXCEPTION 'No autorizado' USING ERRCODE = '42501';
  END IF;
  SELECT captura_en, secciones_desde INTO captura, corte FROM actividad_panel_privada.interacciones_configuracion WHERE id;
  -- Evitar que el agregado semanal permita restar días publicados por sección.
  IF captura IS NULL OR captura >= hasta OR hasta > corte THEN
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
        AND e.evento = ANY (actividad_panel_privada.interacciones_codigos())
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

CREATE OR REPLACE FUNCTION public.obtener_sesiones_cuenta_panel(p_usuario text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  usuario text;
  permiso actividad_panel_privada.interacciones_autorizaciones%ROWTYPE;
  instante timestamptz := statement_timestamp();
  eventos jsonb;
  incluir_secciones boolean;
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

  -- Al retirar el reporte, el cliente anterior vuelve a recibir sólo sus códigos.
  incluir_secciones := to_regprocedure('public.obtener_interacciones_secciones_panel()') IS NOT NULL;
  SELECT coalesce(jsonb_agg(jsonb_build_object('sesion_id', e.sesion_id, 'evento', e.evento,
    'ocurrio_en', e.ocurrio_en, 'publicacion_id', e.publicacion_id) ORDER BY e.ocurrio_en DESC, e.evento_id DESC), '[]')
    INTO eventos FROM (
      SELECT sesion_id, evento, ocurrio_en, publicacion_id, evento_id
      FROM actividad_panel_privada.interacciones_eventos
      WHERE actor_id = permiso.usuario_id AND ocurrio_en >= greatest(permiso.desde, instante - interval '21 days')
        AND ocurrio_en <= instante AND ocurrio_en < permiso.hasta
        AND (incluir_secciones OR evento = ANY (actividad_panel_privada.interacciones_codigos()))
      ORDER BY ocurrio_en DESC, evento_id DESC LIMIT 150
    ) e;
  INSERT INTO actividad_panel_privada.interacciones_accesos (admin_id, usuario_id, consultado_en)
    VALUES (auth.uid(), permiso.usuario_id, instante);
  RETURN jsonb_build_object('estado', 'disponible', 'eventos', eventos);
END;
$$;
COMMIT;
