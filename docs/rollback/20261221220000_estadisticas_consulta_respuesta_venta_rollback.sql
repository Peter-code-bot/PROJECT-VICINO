-- Reversión de 20261221220000: devuelve los cuerpos de 20261217003000 y 20261216140000.
-- Borra la hora de los rechazos anotados desde que se aplicó; los mensajes y las ventas no se tocan.
-- Si una migración posterior cambió alguna de las dos funciones, no la corras: la pisaría.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.obtener_respuesta_consultas_panel() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  inicio date := date_trunc('week', (statement_timestamp() AT TIME ZONE 'America/Mexico_City') - interval '1 day')::date - 7;
  fin date := inicio + 7;
  desde timestamptz := inicio::timestamp AT TIME ZONE 'America/Mexico_City';
  hasta timestamptz := fin::timestamp AT TIME ZONE 'America/Mexico_City';
  dia_inicial date := actividad_panel_privada.activacion_dia_inicial();
  total_consultas bigint;
  total_respondidas bigint;
  total_compradores bigint;
  compradores_respondidos bigint;
  total_vendedores bigint;
  mediana_min integer;
  respuesta jsonb;
BEGIN
  IF NOT actividad_panel_privada.es_admin_aal2()
    OR (auth.jwt()->>'is_anonymous') = 'true' THEN
    RAISE EXCEPTION 'Acceso denegado' USING ERRCODE = '42501';
  END IF;

  respuesta := jsonb_build_object(
    'inicio', to_char(inicio, 'YYYY-MM-DD'),
    'fin', to_char(fin, 'YYYY-MM-DD')
  );

  IF dia_inicial IS NULL OR inicio < dia_inicial THEN
    RETURN respuesta || jsonb_build_object('estado', 'sin_medicion');
  END IF;

  WITH externas AS MATERIALIZED (
    SELECT id FROM actividad_panel_privada.interacciones_cuentas_externas
  ), consultas AS (
    SELECT c.id AS chat_id, c.comprador_id, c.vendedor_id, min(m.created_at) AS consulta_en
    FROM public.chats c
    JOIN externas bc ON bc.id = c.comprador_id
    JOIN externas vc ON vc.id = c.vendedor_id
    JOIN public.messages m ON m.chat_id = c.id
    WHERE c.comprador_id <> c.vendedor_id
      AND m.autor_id = c.comprador_id
      AND m.created_at >= desde AND m.created_at < hasta
      AND m.is_hidden IS FALSE AND m.es_aviso_automatico IS FALSE
      AND (
        m.message_type = 'user_text'
        OR (
          m.message_type = 'purchase_intent'
          AND m.intent_snapshot->>'buyerId' = c.comprador_id::text
          AND m.intent_snapshot->>'sellerId' = c.vendedor_id::text
          AND m.intent_snapshot->>'productId' IS NOT NULL
        )
      )
    GROUP BY c.id, c.comprador_id, c.vendedor_id
  ), respuestas AS (
    SELECT q.chat_id, q.comprador_id, q.vendedor_id, q.consulta_en, resp.respuesta_en
    FROM consultas q
    LEFT JOIN LATERAL (
      SELECT min(r.created_at) AS respuesta_en
      FROM public.messages r
      WHERE r.chat_id = q.chat_id
        AND r.autor_id = q.vendedor_id
        AND r.message_type = 'user_text'
        AND r.is_hidden IS FALSE AND r.es_aviso_automatico IS FALSE
        AND r.created_at > q.consulta_en
        AND r.created_at <= q.consulta_en + interval '24 hours'
    ) resp ON true
  )
  SELECT
    count(*),
    count(*) FILTER (WHERE respuesta_en IS NOT NULL),
    count(DISTINCT comprador_id),
    count(DISTINCT comprador_id) FILTER (WHERE respuesta_en IS NOT NULL),
    count(DISTINCT vendedor_id),
    round(percentile_cont(0.5) WITHIN GROUP (
      ORDER BY extract(epoch FROM (respuesta_en - consulta_en)) / 60.0
    ) FILTER (WHERE respuesta_en IS NOT NULL))::integer
  INTO total_consultas, total_respondidas, total_compradores, compradores_respondidos, total_vendedores, mediana_min
  FROM respuestas;

  IF total_consultas < 5 OR total_compradores < 5 OR total_vendedores < 5
    OR actividad_panel_privada.conteo_publicable(total_respondidas, total_consultas) IS NULL
    OR actividad_panel_privada.conteo_publicable(compradores_respondidos, total_compradores) IS NULL THEN
    RETURN respuesta || jsonb_build_object('estado', 'muestra_insuficiente');
  END IF;

  RETURN respuesta || jsonb_build_object(
    'estado', 'disponible',
    'consultas', total_consultas,
    'respondidas', total_respondidas,
    'mediana_minutos', mediana_min
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.obtener_estadisticas_ventas_chat() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  fin date := (statement_timestamp() AT TIME ZONE 'America/Mexico_City')::date;
  inicio date := fin - 1;
  desde timestamptz := inicio::timestamp AT TIME ZONE 'America/Mexico_City';
  hasta timestamptz := fin::timestamp AT TIME ZONE 'America/Mexico_City';
  resultado jsonb;
BEGIN
  IF NOT actividad_panel_privada.es_admin_aal2()
    OR (auth.jwt()->>'is_anonymous') = 'true' THEN
    RAISE EXCEPTION 'Acceso denegado' USING ERRCODE = '42501';
  END IF;

  WITH externas AS MATERIALIZED (
    SELECT id FROM actividad_panel_privada.interacciones_cuentas_externas
  ), poblacion AS (
    SELECT count(*) AS cantidad FROM externas
  ), ventas AS MATERIALIZED (
    SELECT s.buyer_id, s.seller_id, s.initiated_by, s.created_at,
      s.buyer_confirmed, s.buyer_confirmed_at, s.seller_confirmed, s.seller_confirmed_at,
      s.status, s.completed_at, s.cancelled_by, s.cancelled_at
    FROM public.sale_confirmations s
    JOIN public.chats c ON c.id = s.chat_id
      AND c.comprador_id = s.buyer_id AND c.vendedor_id = s.seller_id
    JOIN externas b ON b.id = s.buyer_id
    JOIN externas v ON v.id = s.seller_id
    WHERE (s.created_at >= desde AND s.created_at < hasta)
       OR (s.buyer_confirmed_at >= desde AND s.buyer_confirmed_at < hasta)
       OR (s.seller_confirmed_at >= desde AND s.seller_confirmed_at < hasta)
       OR (s.completed_at >= desde AND s.completed_at < hasta)
       OR (s.cancelled_at >= desde AND s.cancelled_at < hasta)
  ), eventos AS (
    SELECT 'solicitadas' AS accion, initiated_by AS actor, created_at AS momento FROM ventas
    UNION ALL
    SELECT 'comprador', buyer_id, buyer_confirmed_at FROM ventas
      WHERE buyer_confirmed IS TRUE AND initiated_by <> buyer_id
    UNION ALL
    SELECT 'vendedor', seller_id, seller_confirmed_at FROM ventas
      WHERE seller_confirmed IS TRUE AND initiated_by <> seller_id
    UNION ALL
    SELECT 'completadas', seller_id, completed_at FROM ventas
      WHERE status = 'completed' AND buyer_confirmed IS TRUE AND seller_confirmed IS TRUE
    UNION ALL
    SELECT 'canceladas', cancelled_by, cancelled_at FROM ventas
      WHERE status = 'cancelled' AND cancelled_by IN (buyer_id, seller_id)
  ), conteos AS (
    SELECT accion, count(*) AS total, count(DISTINCT actor) AS personas FROM eventos
    WHERE momento >= desde AND momento < hasta
    GROUP BY accion
  ), acciones(accion, orden) AS (
    VALUES ('solicitadas',1), ('comprador',2), ('vendedor',3), ('completadas',4), ('canceladas',5)
  ), filas AS (
    SELECT a.accion, a.orden, coalesce(c.total, 0) AS total,
      actividad_panel_privada.conteo_publicable(coalesce(c.personas, 0), p.cantidad) AS personas
    FROM acciones a LEFT JOIN conteos c USING (accion) CROSS JOIN poblacion p
  )
  SELECT jsonb_build_object('inicio', inicio, 'fin', fin, 'filas',
    jsonb_agg(jsonb_build_object('accion', accion,
      'total', CASE WHEN personas IS NOT NULL THEN total END,
      'personas', personas) ORDER BY orden)) INTO resultado FROM filas;
  RETURN resultado;
END;
$$;

DROP TRIGGER IF EXISTS registrar_solicitud_rechazada ON public.messages;
DROP FUNCTION IF EXISTS actividad_panel_privada.registrar_solicitud_rechazada();
DROP TABLE IF EXISTS actividad_panel_privada.solicitudes_rechazadas;

COMMIT;
