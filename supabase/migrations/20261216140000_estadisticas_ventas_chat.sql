-- Resultados de ventas vinculadas a chats para el último día civil completo.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION public.obtener_estadisticas_ventas_chat() RETURNS jsonb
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

REVOKE ALL ON FUNCTION public.obtener_estadisticas_ventas_chat() FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.obtener_estadisticas_ventas_chat() TO authenticated;

-- Acciones identificadas de Chat y Comunidades.
ALTER TABLE actividad_panel_privada.interacciones_eventos
  ADD COLUMN IF NOT EXISTS evento_original_estadisticas text;

CREATE OR REPLACE FUNCTION actividad_panel_privada.interacciones_evento_de_estadisticas(codigo text) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT SET search_path = '' AS $$
  SELECT codigo COLLATE "C" ~ '\Achat:(abrir_confirmacion_venta|enviar_propuesta_venta|aceptar_intencion_venta|rechazar_intencion_compra|confirmar_comprador|confirmar_vendedor|cancelar_operacion|proponer_condiciones_venta)\Z'
    OR codigo COLLATE "C" ~ '\Acomunidades:(comentar_comunidad|reaccion_comunidad|publicar_post_comunidad)\Z'
    OR codigo COLLATE "C" ~ '\Ainicio:explorar_mapa\Z'
    OR codigo COLLATE "C" ~ '\Amapa:(limpiar_busqueda|ver_busqueda|ver_zonas|ocultar_zonas|seleccionar_zona|ver_area)\Z';
$$;
REVOKE ALL ON FUNCTION actividad_panel_privada.interacciones_evento_de_estadisticas(text)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION actividad_panel_privada.interacciones_evento_valido(codigo text) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT SET search_path = '' AS $$
  SELECT codigo = ANY (actividad_panel_privada.interacciones_codigos())
    OR codigo = 'publicar:publicacion_creada'
    OR codigo COLLATE "C" ~ '\A(inicio|siguiendo|tienda|ficha|buscar|solicitudes|comunidades|chat|publicar|ventas|perfil|mapa|favoritos|actividad|configuracion|otras):(vista|menu|publicar|comprar|mensaje|enviar_mensaje|publicar_solicitud|publicar_comunidad|guardar|compartir|cerrar|filtro|seguir|(boton|enlace|control)_[0-9a-f]{8})\Z'
    OR actividad_panel_privada.interacciones_evento_de_estadisticas(codigo);
$$;

-- Recupera las etiquetas precisas que se conservaron durante la reversión.
UPDATE actividad_panel_privada.interacciones_eventos
SET evento = evento_original_estadisticas, evento_original_estadisticas = NULL
WHERE evento_original_estadisticas IS NOT NULL;

COMMIT;
