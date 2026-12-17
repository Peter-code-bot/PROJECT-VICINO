-- Presencia de primer plano y actividad diaria para el panel administrativo.
-- Habilitar presencia desde el Dashboard después de comprobar el trabajo de purga.
-- Reversión: docs/rollback/20261214190000_actividad_panel_admin_rollback.sql.

CREATE SCHEMA actividad_panel_privada;
REVOKE ALL ON SCHEMA actividad_panel_privada FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE actividad_panel_privada.configuracion (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  presencia_habilitada boolean NOT NULL DEFAULT false,
  presencia_iniciada boolean NOT NULL DEFAULT false
);
INSERT INTO actividad_panel_privada.configuracion DEFAULT VALUES;

CREATE TABLE actividad_panel_privada.presencia (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  vista_en timestamptz NOT NULL
);
CREATE INDEX presencia_vista_en_idx ON actividad_panel_privada.presencia (vista_en);

ALTER TABLE actividad_panel_privada.configuracion ENABLE ROW LEVEL SECURITY;
ALTER TABLE actividad_panel_privada.presencia ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA actividad_panel_privada FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION actividad_panel_privada.es_admin_aal2() RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(auth.jwt()->>'aal', '') = 'aal2' AND EXISTS (
    SELECT 1 FROM public.user_roles WHERE user_id = auth.uid() AND role = 'admin'
  );
$$;

CREATE FUNCTION actividad_panel_privada.conteo_publicable(p_total bigint, p_poblacion bigint) RETURNS bigint
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN p_total BETWEEN 1 AND 4 OR p_poblacion - p_total BETWEEN 1 AND 4 THEN NULL ELSE p_total END;
$$;

CREATE FUNCTION public.registrar_presencia_panel() RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  actor uuid := auth.uid();
  instante timestamptz := statement_timestamp();
  iniciada boolean;
BEGIN
  SELECT presencia_iniciada INTO iniciada
    FROM actividad_panel_privada.configuracion WHERE id AND presencia_habilitada;
  IF NOT FOUND OR actor IS NULL OR auth.jwt()->>'is_anonymous' = 'true'
    OR NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = actor)
    OR EXISTS (SELECT 1 FROM public.cuentas_internas WHERE user_id = actor) THEN
    RETURN false;
  END IF;

  INSERT INTO actividad_panel_privada.presencia AS anterior (user_id, vista_en)
    VALUES (actor, instante)
    ON CONFLICT (user_id) DO UPDATE SET vista_en = excluded.vista_en
    WHERE anterior.vista_en <= excluded.vista_en - interval '20 seconds';

  IF NOT iniciada THEN
    UPDATE actividad_panel_privada.configuracion SET presencia_iniciada = true
      WHERE id AND presencia_habilitada AND NOT presencia_iniciada;
  END IF;
  RETURN true;
END;
$$;

CREATE FUNCTION public.obtener_presencia_panel() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  corte timestamptz := statement_timestamp();
  poblacion bigint;
  activos bigint;
  publicable bigint;
BEGIN
  IF NOT actividad_panel_privada.es_admin_aal2() THEN
    RAISE EXCEPTION 'No autorizado' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM actividad_panel_privada.configuracion WHERE id AND presencia_habilitada AND presencia_iniciada
  ) THEN
    RETURN jsonb_build_object('estado', 'sin_medicion');
  END IF;

  WITH externas AS MATERIALIZED (
    SELECT p.id FROM public.profiles p
    WHERE NOT EXISTS (SELECT 1 FROM public.cuentas_internas i WHERE i.user_id = p.id)
  )
  SELECT (SELECT count(*) FROM externas), count(*) INTO poblacion, activos
  FROM actividad_panel_privada.presencia p JOIN externas e ON e.id = p.user_id
  WHERE p.vista_en >= corte - interval '60 seconds' AND p.vista_en <= corte;

  publicable := actividad_panel_privada.conteo_publicable(activos, poblacion);
  IF publicable IS NULL THEN
    RETURN jsonb_build_object('estado', 'muestra_insuficiente');
  END IF;
  RETURN jsonb_build_object('estado', 'disponible', 'total', publicable);
END;
$$;

-- Equivale a usuarios_activos de metricas_semanales_externas, con fechas
-- civiles diarias y filtros de tiempo por fuente. Un único semanal no se
-- puede desglosar en días porque una cuenta puede actuar en varios de ellos.
CREATE FUNCTION actividad_panel_privada.acciones_diarias(p_desde timestamptz, p_hasta timestamptz)
RETURNS TABLE (dia date, total bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH externas AS MATERIALIZED (
    SELECT p.id FROM public.profiles p
    WHERE NOT EXISTS (SELECT 1 FROM public.cuentas_internas i WHERE i.user_id = p.id)
  ), acciones AS (
    SELECT ps.creador_id AS user_id, ps.created_at AS en
    FROM public.products_services ps
    WHERE ps.estatus <> 'borrador' AND ps.created_at >= p_desde AND ps.created_at < p_hasta
    UNION ALL
    SELECT m.autor_id, m.created_at
    FROM public.messages m JOIN public.chats c ON c.id = m.chat_id
    WHERE m.message_type = 'user_text' AND m.created_at >= p_desde AND m.created_at < p_hasta
      AND c.comprador_id IN (SELECT id FROM externas) AND c.vendedor_id IN (SELECT id FROM externas)
    UNION ALL
    SELECT r.buyer_id, r.created_at FROM public.purchase_requests r
    WHERE r.created_at >= p_desde AND r.created_at < p_hasta
    UNION ALL
    SELECT rr.seller_id, rr.created_at
    FROM public.request_responses rr JOIN public.purchase_requests r ON r.id = rr.request_id
    WHERE rr.created_at >= p_desde AND rr.created_at < p_hasta AND r.buyer_id IN (SELECT id FROM externas)
    UNION ALL
    SELECT f.usuario_id, f.created_at
    FROM public.favorites f JOIN public.products_services ps ON ps.id = f.producto_id
    WHERE f.created_at >= p_desde AND f.created_at < p_hasta AND ps.creador_id IN (SELECT id FROM externas)
    UNION ALL
    SELECT sf.follower_id, sf.created_at FROM public.store_follows sf
    WHERE sf.created_at >= p_desde AND sf.created_at < p_hasta AND sf.store_id IN (SELECT id FROM externas)
    UNION ALL
    SELECT s.seller_id, s.seller_confirmed_at FROM public.sale_confirmations s
    WHERE s.seller_confirmed_at >= p_desde AND s.seller_confirmed_at < p_hasta AND s.buyer_id IN (SELECT id FROM externas)
    UNION ALL
    SELECT s.buyer_id, s.buyer_confirmed_at FROM public.sale_confirmations s
    WHERE s.buyer_confirmed_at >= p_desde AND s.buyer_confirmed_at < p_hasta AND s.seller_id IN (SELECT id FROM externas)
    UNION ALL
    SELECT rv.reviewer_id, rv.created_at FROM public.reviews rv
    WHERE rv.created_at >= p_desde AND rv.created_at < p_hasta AND rv.reviewed_id IN (SELECT id FROM externas)
    UNION ALL
    SELECT cp.author_id, cp.created_at FROM public.community_posts cp
    WHERE cp.created_at >= p_desde AND cp.created_at < p_hasta
  )
  SELECT (a.en AT TIME ZONE 'America/Mexico_City')::date, count(DISTINCT a.user_id)
  FROM acciones a JOIN externas e ON e.id = a.user_id
  GROUP BY 1;
$$;

CREATE FUNCTION public.obtener_actividad_panel(p_inicio date, p_fin date) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  hoy date := (statement_timestamp() AT TIME ZONE 'America/Mexico_City')::date;
  fecha_ayer date := hoy - 1;
  zona constant text := 'America/Mexico_City';
  respuesta jsonb;
BEGIN
  IF NOT actividad_panel_privada.es_admin_aal2() THEN
    RAISE EXCEPTION 'No autorizado' USING ERRCODE = '42501';
  END IF;

  IF p_inicio IS NULL OR p_fin IS NULL OR p_inicio < hoy - 400 OR p_inicio > hoy
    OR p_fin <= p_inicio OR p_fin > hoy + 1 THEN
    RAISE EXCEPTION 'Periodo inválido' USING ERRCODE = '22023';
  END IF;
  IF p_fin - p_inicio > 31 THEN
    RAISE EXCEPTION 'Periodo inválido' USING ERRCODE = '22023';
  END IF;

  WITH externas AS MATERIALIZED (
    SELECT p.id FROM public.profiles p
    WHERE NOT EXISTS (SELECT 1 FROM public.cuentas_internas i WHERE i.user_id = p.id)
  ), poblacion AS (
    SELECT count(*) AS total FROM externas
  ), fechas AS (
    SELECT p_inicio + n AS dia FROM generate_series(0, p_fin - p_inicio - 1) AS n
    UNION
    SELECT fecha_ayer
  ), acciones AS (
    SELECT * FROM actividad_panel_privada.acciones_diarias(
      p_inicio::timestamp AT TIME ZONE zona, p_fin::timestamp AT TIME ZONE zona
    )
    UNION ALL
    SELECT a.* FROM (SELECT fecha_ayer AS dia WHERE fecha_ayer < p_inicio OR fecha_ayer >= p_fin) ayer_fuera
    CROSS JOIN LATERAL actividad_panel_privada.acciones_diarias(
      ayer_fuera.dia::timestamp AT TIME ZONE zona, (ayer_fuera.dia + 1)::timestamp AT TIME ZONE zona
    ) a
  ), visitas AS (
    SELECT f.dia, count(e.id) AS total
    FROM fechas f JOIN public.actividad_diaria ad ON ad.dia = f.dia
    LEFT JOIN externas e ON e.id = ad.user_id
    GROUP BY f.dia
  ), publicadas AS (
    SELECT f.dia,
      actividad_panel_privada.conteo_publicable(coalesce(a.total, CASE WHEN v.dia IS NOT NULL THEN 0 END), p.total) AS activos,
      actividad_panel_privada.conteo_publicable(v.total, p.total) AS visitas
    FROM fechas f CROSS JOIN poblacion p
    LEFT JOIN acciones a ON a.dia = f.dia
    LEFT JOIN visitas v ON v.dia = f.dia
  )
  SELECT jsonb_build_object(
    'dias', jsonb_agg(jsonb_build_object('dia', to_char(dia, 'YYYY-MM-DD'), 'activos', activos, 'visitas', visitas) ORDER BY dia)
      FILTER (WHERE dia >= p_inicio AND dia < p_fin),
    'ayer', max(activos) FILTER (WHERE dia = fecha_ayer)
  ) INTO respuesta FROM publicadas;

  RETURN respuesta;
END;
$$;

CREATE FUNCTION actividad_panel_privada.purgar_presencia() RETURNS void
LANGUAGE sql SET search_path = '' AS $$
  DELETE FROM actividad_panel_privada.presencia WHERE vista_en < statement_timestamp() - interval '2 hours';
$$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA actividad_panel_privada FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.registrar_presencia_panel(), public.obtener_presencia_panel(),
  public.obtener_actividad_panel(date, date) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.registrar_presencia_panel(), public.obtener_presencia_panel(),
  public.obtener_actividad_panel(date, date) TO authenticated;

-- En entornos sin pg_cron, mantener presencia_habilitada en false hasta disponer de purga programada.
DO $cron$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('vicino-purgar-presencia-panel', '17 * * * *', 'SELECT actividad_panel_privada.purgar_presencia()');
  END IF;
END;
$cron$;
