-- Qué cuenta como consulta, como respuesta y como venta en Estadísticas.
-- Consulta: la primera vez que una persona le pregunta a la otra en su chat. Antes se repetía cada semana que el chat siguiera.
-- Respuesta: escribir, aceptar o rechazar la solicitud, o proponer la venta. Antes solo contaba escribir.
-- Venta: entre las dos personas del chat, compre quien compre. Antes se perdía si compraba quien figura como vendedor.
-- Cambia dos funciones de lectura y anota la hora de cada rechazo, que no quedaba en ningún lado.
-- Reversión: docs/rollback/20261221220000_estadisticas_consulta_respuesta_venta_rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Las dos funciones se reescriben enteras: si la viva no es la revisada, no se aplica nada.
DO $$
DECLARE
  distintas text;
BEGIN
  SELECT string_agg(e.nombre, ', ') INTO distintas
  FROM (VALUES
    ('obtener_respuesta_consultas_panel', 'abe1d2d42957590b39e090ba8b7ab477'),
    ('obtener_estadisticas_ventas_chat', '10fd574d02beb9cafc1864bbd305e2c8')
  ) AS e(nombre, huella)
  LEFT JOIN pg_catalog.pg_proc p ON p.oid = to_regprocedure('public.' || e.nombre || '()')
  WHERE md5(regexp_replace(p.prosrc, '\s+', '', 'g')) IS DISTINCT FROM e.huella;
  IF distintas IS NOT NULL THEN
    RAISE EXCEPTION 'El cuerpo vivo no es el revisado: %', distintas;
  END IF;
END;
$$;

-- Aceptar deja una fila en sale_confirmations. Rechazar solo cambia intent_status: la hora se anota aquí.
CREATE TABLE actividad_panel_privada.solicitudes_rechazadas (
  mensaje_id uuid PRIMARY KEY REFERENCES public.messages(id) ON DELETE CASCADE,
  rechazada_en timestamptz NOT NULL
);
ALTER TABLE actividad_panel_privada.solicitudes_rechazadas ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON actividad_panel_privada.solicitudes_rechazadas FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION actividad_panel_privada.registrar_solicitud_rechazada() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO actividad_panel_privada.solicitudes_rechazadas (mensaje_id, rechazada_en)
  VALUES (NEW.id, statement_timestamp())
  ON CONFLICT (mensaje_id) DO NOTHING;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION actividad_panel_privada.registrar_solicitud_rechazada() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER registrar_solicitud_rechazada
  AFTER UPDATE OF intent_status ON public.messages
  FOR EACH ROW WHEN (NEW.intent_status = 'rejected' AND OLD.intent_status IS DISTINCT FROM 'rejected')
  EXECUTE FUNCTION actividad_panel_privada.registrar_solicitud_rechazada();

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
  ), conversaciones AS MATERIALIZED (
    -- La pareja comparte un solo chat, y sus papeles no cambian si después compra quien vendía. Un texto no
    -- dice sobre qué publicación es: solo es consulta si con él empieza el chat quien figura como comprador.
    SELECT c.id, c.comprador_id, c.vendedor_id, (
      SELECT m.autor_id
      FROM public.messages m
      WHERE m.chat_id = c.id AND m.message_type IN ('user_text', 'purchase_intent')
        AND m.es_aviso_automatico IS FALSE
      ORDER BY m.created_at
      LIMIT 1
    ) AS empieza_id
    FROM public.chats c
    JOIN externas bc ON bc.id = c.comprador_id
    JOIN externas vc ON vc.id = c.vendedor_id
    WHERE c.comprador_id <> c.vendedor_id
      AND EXISTS (
        SELECT 1 FROM public.messages m
        WHERE m.chat_id = c.id AND m.created_at >= desde AND m.created_at < hasta
      )
  ), preguntas AS (
    SELECT c.id AS chat_id, m.autor_id AS comprador_id, otra.id AS vendedor_id, m.created_at, m.is_hidden
    FROM conversaciones c
    JOIN public.messages m ON m.chat_id = c.id AND m.autor_id IN (c.comprador_id, c.vendedor_id)
    CROSS JOIN LATERAL (
      SELECT CASE WHEN m.autor_id = c.comprador_id THEN c.vendedor_id ELSE c.comprador_id END AS id
    ) otra
    WHERE m.created_at < hasta
      AND m.message_type IN ('user_text', 'purchase_intent') AND m.es_aviso_automatico IS FALSE
      AND (
        (m.autor_id = c.comprador_id AND c.empieza_id = c.comprador_id)
        -- Una solicitud de compra sí guarda quién compra y quién vende.
        OR (
          m.message_type = 'purchase_intent'
          AND m.intent_snapshot->>'buyerId' = m.autor_id::text
          AND m.intent_snapshot->>'sellerId' = otra.id::text
          AND m.intent_snapshot->>'productId' IS NOT NULL
        )
      )
  ), consultas AS (
    -- Un mensaje oculto no cuenta, pero ocultar el primero no convierte en nueva una conversación vieja.
    SELECT chat_id, comprador_id, vendedor_id, min(created_at) FILTER (WHERE is_hidden IS FALSE) AS consulta_en
    FROM preguntas
    GROUP BY chat_id, comprador_id, vendedor_id
    HAVING min(created_at) >= desde AND bool_or(is_hidden IS FALSE)
  ), respuestas AS (
    SELECT q.comprador_id, q.vendedor_id, q.consulta_en, resp.respuesta_en
    FROM consultas q
    LEFT JOIN LATERAL (
      SELECT min(r.en) AS respuesta_en
      FROM (
        SELECT m.created_at AS en
        FROM public.messages m
        WHERE m.chat_id = q.chat_id AND m.autor_id = q.vendedor_id
          AND m.message_type = 'user_text'
          AND m.is_hidden IS FALSE AND m.es_aviso_automatico IS FALSE
        UNION ALL
        SELECT s.created_at
        FROM public.sale_confirmations s
        WHERE s.chat_id = q.chat_id AND s.initiated_by = q.vendedor_id
          AND s.seller_id = q.vendedor_id AND s.buyer_id = q.comprador_id
        UNION ALL
        SELECT z.rechazada_en
        FROM actividad_panel_privada.solicitudes_rechazadas z
        JOIN public.messages m ON m.id = z.mensaje_id
        WHERE m.chat_id = q.chat_id AND m.autor_id = q.comprador_id
      ) r
      WHERE r.en > q.consulta_en AND r.en <= q.consulta_en + interval '24 hours'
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
    -- La pareja comparte un solo chat: quien figura como vendedor también puede comprar.
    JOIN public.chats c ON c.id = s.chat_id
      AND ((c.comprador_id = s.buyer_id AND c.vendedor_id = s.seller_id)
        OR (c.comprador_id = s.seller_id AND c.vendedor_id = s.buyer_id))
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

REVOKE ALL ON FUNCTION public.obtener_respuesta_consultas_panel(), public.obtener_estadisticas_ventas_chat()
  FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.obtener_respuesta_consultas_panel(), public.obtener_estadisticas_ventas_chat()
  TO authenticated;

COMMIT;
