-- Fase 2 de Estadísticas: respuesta a consultas en 24 h, resultados de dominio y 19 controles prioritarios.
-- Reversión: docs/rollback/20261217003000_estadisticas_fase2_respuesta_y_resultados_rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION public.obtener_respuesta_consultas_panel() RETURNS jsonb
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

CREATE FUNCTION public.obtener_estadisticas_dominio_panel() RETURNS jsonb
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
  ), conteos AS (
    SELECT 'solicitudes_creadas' AS accion, count(*) AS total, count(DISTINCT r.buyer_id) AS personas
    FROM public.purchase_requests r
    JOIN externas x ON x.id = r.buyer_id
    WHERE r.created_at >= desde AND r.created_at < hasta
    UNION ALL
    SELECT 'ofertas_enviadas', count(*), count(DISTINCT rr.seller_id)
    FROM public.request_responses rr
    JOIN public.purchase_requests r ON r.id = rr.request_id
    JOIN externas s ON s.id = rr.seller_id
    JOIN externas b ON b.id = r.buyer_id
    WHERE rr.created_at >= desde AND rr.created_at < hasta
    UNION ALL
    SELECT 'mensajes_enviados', count(*), count(DISTINCT m.autor_id)
    FROM public.messages m
    JOIN public.chats c ON c.id = m.chat_id
    JOIN externas a ON a.id = m.autor_id
    JOIN externas cp ON cp.id = CASE
      WHEN m.autor_id = c.comprador_id THEN c.vendedor_id
      WHEN m.autor_id = c.vendedor_id THEN c.comprador_id
    END
    WHERE m.message_type = 'user_text'
      AND m.is_hidden IS FALSE AND m.es_aviso_automatico IS FALSE
      AND m.created_at >= desde AND m.created_at < hasta
    UNION ALL
    SELECT 'comunidad_posts', count(*), count(DISTINCT p.author_id)
    FROM public.community_posts p
    JOIN externas x ON x.id = p.author_id
    WHERE p.parent_post_id IS NULL AND p.is_hidden IS FALSE
      AND p.created_at >= desde AND p.created_at < hasta
    UNION ALL
    SELECT 'comunidad_comentarios', count(*), count(DISTINCT p.author_id)
    FROM public.community_posts p
    JOIN externas x ON x.id = p.author_id
    WHERE p.parent_post_id IS NOT NULL AND p.is_hidden IS FALSE
      AND p.created_at >= desde AND p.created_at < hasta
    UNION ALL
    SELECT 'comunidad_miembros', count(*), count(DISTINCT cm.user_id)
    FROM public.community_members cm
    JOIN externas x ON x.id = cm.user_id
    WHERE cm.left_at IS NULL
      AND cm.joined_at >= desde AND cm.joined_at < hasta
    UNION ALL
    SELECT 'comunidad_invitaciones_creadas', count(*), count(DISTINCT ci.creada_por)
    FROM public.community_invites ci
    JOIN externas x ON x.id = ci.creada_por
    WHERE ci.created_at >= desde AND ci.created_at < hasta
    UNION ALL
    SELECT 'comunidad_invitaciones_canjeadas', count(*), count(DISTINCT cr.user_id)
    FROM public.community_invite_redemptions cr
    JOIN externas x ON x.id = cr.user_id
    WHERE cr.created_at >= desde AND cr.created_at < hasta
    UNION ALL
    SELECT 'comunidad_eventos_creados', count(*), count(DISTINCT ce.creado_por)
    FROM public.community_events ce
    JOIN externas x ON x.id = ce.creado_por
    WHERE ce.created_at >= desde AND ce.created_at < hasta
    UNION ALL
    SELECT 'comunidad_eventos_rsvps', count(*), count(DISTINCT er.user_id)
    FROM public.community_event_rsvps er
    JOIN externas x ON x.id = er.user_id
    WHERE er.created_at >= desde AND er.created_at < hasta
    UNION ALL
    SELECT 'enlaces_externos', count(*), count(DISTINCT cl.vendedor_id)
    FROM public.clics_enlaces_negocio cl
    JOIN externas x ON x.id = cl.vendedor_id
    WHERE cl.con_sesion IS TRUE
      AND cl.created_at >= desde AND cl.created_at < hasta
    UNION ALL
    SELECT 'citas_creadas', count(*), count(DISTINCT ap.buyer_id)
    FROM public.appointments ap
    JOIN externas b ON b.id = ap.buyer_id
    JOIN externas v ON v.id = ap.seller_id
    WHERE ap.created_at >= desde AND ap.created_at < hasta
    UNION ALL
    SELECT 'resenas_enviadas', count(*), count(DISTINCT rv.reviewer_id)
    FROM public.reviews rv
    JOIN externas x ON x.id = rv.reviewer_id
    WHERE rv.is_hidden IS FALSE AND rv.visible IS TRUE
      AND rv.created_at >= desde AND rv.created_at < hasta
  ), acciones(accion, orden) AS (
    VALUES
      ('solicitudes_creadas', 1),
      ('ofertas_enviadas', 2),
      ('mensajes_enviados', 3),
      ('comunidad_posts', 4),
      ('comunidad_comentarios', 5),
      ('comunidad_miembros', 6),
      ('comunidad_invitaciones_creadas', 7),
      ('comunidad_invitaciones_canjeadas', 8),
      ('comunidad_eventos_creados', 9),
      ('comunidad_eventos_rsvps', 10),
      ('enlaces_externos', 11),
      ('citas_creadas', 12),
      ('resenas_enviadas', 13)
  ), filas AS (
    SELECT a.accion, a.orden, coalesce(c.total, 0) AS total,
      actividad_panel_privada.conteo_publicable(coalesce(c.personas, 0), p.cantidad) AS personas
    FROM acciones a
    LEFT JOIN conteos c USING (accion)
    CROSS JOIN poblacion p
  )
  SELECT jsonb_build_object(
    'inicio', to_char(inicio, 'YYYY-MM-DD'),
    'fin', to_char(fin, 'YYYY-MM-DD'),
    'filas', jsonb_agg(
      jsonb_build_object(
        'accion', accion,
        'total', CASE WHEN personas IS NOT NULL THEN total END,
        'personas', personas
      ) ORDER BY orden
    )
  ) INTO resultado
  FROM filas;

  RETURN resultado;
END;
$$;

REVOKE ALL ON FUNCTION public.obtener_respuesta_consultas_panel(), public.obtener_estadisticas_dominio_panel()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.obtener_respuesta_consultas_panel(), public.obtener_estadisticas_dominio_panel()
  TO authenticated;

CREATE OR REPLACE FUNCTION actividad_panel_privada.interacciones_evento_de_estadisticas(codigo text) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT SET search_path = '' AS $$
  SELECT codigo COLLATE "C" ~ '\Achat:(abrir_confirmacion_venta|enviar_propuesta_venta|aceptar_intencion_venta|rechazar_intencion_compra|confirmar_comprador|confirmar_vendedor|cancelar_operacion|proponer_condiciones_venta)\Z'
    OR codigo COLLATE "C" ~ '\Acomunidades:(comentar_comunidad|reaccion_comunidad|publicar_post_comunidad|crear_invitacion|copiar_invitacion|whatsapp_invitacion|qr_invitacion|revocar_invitacion|asistir_evento|quitar_asistencia_evento|como_llegar_evento|calendario_evento|crear_evento|editar_evento|cancelar_evento|ver_asistentes_evento)\Z'
    OR codigo COLLATE "C" ~ '\Ainicio:(explorar_mapa|ir_solicitudes|ir_comunidades)\Z'
    OR codigo COLLATE "C" ~ '\Amapa:(limpiar_busqueda|ver_busqueda|ver_zonas|ocultar_zonas|seleccionar_zona|ver_area)\Z'
    OR codigo COLLATE "C" ~ '\Asolicitudes:(abrir_crear_solicitud|abrir_oferta|enviar_oferta|aceptar_y_chatear)\Z';
$$;
REVOKE ALL ON FUNCTION actividad_panel_privada.interacciones_evento_de_estadisticas(text)
  FROM PUBLIC, anon, authenticated, service_role;

UPDATE actividad_panel_privada.interacciones_eventos
SET evento = evento_original_estadisticas, evento_original_estadisticas = NULL
WHERE evento_original_estadisticas IS NOT NULL
  AND actividad_panel_privada.interacciones_evento_de_estadisticas(evento_original_estadisticas);

COMMIT;
