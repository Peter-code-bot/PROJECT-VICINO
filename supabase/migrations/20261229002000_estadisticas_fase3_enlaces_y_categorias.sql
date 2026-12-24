-- Fase 3 de Estadísticas: privacidad de enlaces externos e instrumentación de categorías en Inicio y Buscar.
-- Reversión: docs/rollback/20261229002000_estadisticas_fase3_enlaces_y_categorias_rollback.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE actividad_panel_privada.interacciones_configuracion
  ADD COLUMN IF NOT EXISTS inicio_categorias_desde timestamptz;
UPDATE actividad_panel_privada.interacciones_configuracion
SET inicio_categorias_desde = statement_timestamp()
WHERE id AND inicio_categorias_desde IS NULL;

-- Registra un toque de categoría en Inicio en un solo evento (sin doble conteo)
-- y fija categoria_id únicamente si el slug existe y está activo en public.categories.
-- Los slugs inactivos, desconocidos o la opción universitaria conservan inicio_categoria con categoria_id NULL.
CREATE OR REPLACE FUNCTION public.registrar_categoria_inicio_panel(
  p_categoria text,
  p_evento_id uuid,
  p_sesion_id uuid
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  actor uuid := auth.uid();
  categoria uuid;
BEGIN
  IF p_sesion_id IS NULL OR p_evento_id IS NULL OR actor IS NULL
    OR NOT public.puede_capturar_interacciones_panel() THEN
    RETURN false;
  END IF;

  IF p_categoria IS NOT NULL AND length(p_categoria) <= 100 THEN
    SELECT c.id INTO categoria
      FROM public.categories c
     WHERE c.slug = p_categoria AND c.activo IS TRUE;
  END IF;

  -- Mismo orden de bloqueo que registrar_busqueda_categoria_panel y registrar_interaccion_panel.
  PERFORM 1 FROM actividad_panel_privada.interacciones_configuracion WHERE id FOR SHARE;
  IF NOT public.puede_capturar_interacciones_panel() THEN
    RETURN false;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('panel:interacciones:' || actor::text, 0));

  IF NOT public.registrar_interaccion_panel(p_sesion_id, p_evento_id, 'inicio_categoria') THEN
    RETURN false;
  END IF;

  IF categoria IS NOT NULL THEN
    UPDATE actividad_panel_privada.interacciones_eventos e
       SET categoria_id = categoria
     WHERE e.actor_id = actor
       AND e.evento_id = p_evento_id
       AND e.evento = 'inicio_categoria'
       AND e.categoria_id IS NULL;
  END IF;

  RETURN true;
END;
$$;

-- Añade el 4.º ranking 'inicio' («Categorías más exploradas en Inicio») conservando
-- intactos 'buscadas', 'solicitadas' y 'publicadas', con corte diario CDMX y umbral anti-inferencia.
CREATE OR REPLACE FUNCTION public.obtener_estadisticas_categorias() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  fin date := (statement_timestamp() AT TIME ZONE 'America/Mexico_City')::date;
  inicio date := fin - 7;
  hasta timestamptz := fin::timestamp AT TIME ZONE 'America/Mexico_City';
  captura_local timestamp;
  captura_inicio_local timestamp;
  primer_dia date;
  primer_dia_inicio date;
  resultado jsonb;
BEGIN
  IF NOT actividad_panel_privada.es_admin_aal2() OR (auth.jwt()->>'is_anonymous') = 'true' THEN
    RAISE EXCEPTION 'Acceso denegado' USING ERRCODE = '42501';
  END IF;

  SELECT CASE WHEN categorias_desde IS NOT NULL THEN greatest(captura_en, categorias_desde) AT TIME ZONE 'America/Mexico_City' END,
         CASE WHEN inicio_categorias_desde IS NOT NULL THEN greatest(captura_en, inicio_categorias_desde) AT TIME ZONE 'America/Mexico_City' END
    INTO captura_local, captura_inicio_local
    FROM actividad_panel_privada.interacciones_configuracion
   WHERE id AND captura_en <= statement_timestamp();

  IF captura_local IS NOT NULL THEN
    primer_dia := greatest(inicio, captura_local::date + (captura_local::time <> time '00:00')::int);
  END IF;
  IF captura_inicio_local IS NOT NULL THEN
    primer_dia_inicio := greatest(inicio, captura_inicio_local::date + (captura_inicio_local::time <> time '00:00')::int);
  END IF;

  WITH externas AS MATERIALIZED (
    SELECT id FROM actividad_panel_privada.interacciones_cuentas_externas
  ), poblacion AS (
    SELECT count(*) AS cantidad FROM externas
  ), totales AS (
    SELECT 'inicio' AS tipo,
      e.categoria_id, count(DISTINCT e.actor_id) AS personas,
      count(DISTINCT (e.actor_id, e.sesion_id)) AS total
    FROM actividad_panel_privada.interacciones_eventos e
    JOIN externas x ON x.id = e.actor_id
    WHERE e.evento = 'inicio_categoria' AND e.categoria_id IS NOT NULL
      AND primer_dia_inicio IS NOT NULL
      AND e.ocurrio_en >= (primer_dia_inicio::timestamp AT TIME ZONE 'America/Mexico_City') AND e.ocurrio_en < hasta
    GROUP BY e.categoria_id
    UNION ALL
    SELECT CASE WHEN e.evento = 'buscar:filtro' THEN 'buscadas' ELSE 'publicadas' END AS tipo,
      e.categoria_id, count(DISTINCT e.actor_id) AS personas,
      CASE WHEN e.evento = 'buscar:filtro' THEN count(DISTINCT (e.actor_id, e.sesion_id)) ELSE count(*) END AS total
    FROM actividad_panel_privada.interacciones_eventos e
    JOIN externas x ON x.id = e.actor_id
    WHERE e.evento IN ('buscar:filtro', 'publicar:publicacion_creada') AND e.categoria_id IS NOT NULL
      AND e.ocurrio_en >= (primer_dia::timestamp AT TIME ZONE 'America/Mexico_City') AND e.ocurrio_en < hasta
    GROUP BY e.evento, e.categoria_id
    UNION ALL
    SELECT 'solicitadas', pc.categoria_id, count(DISTINCT r.buyer_id), count(*)
    FROM public.purchase_requests r
    JOIN public.purchase_request_categories pc ON pc.request_id = r.id
    JOIN externas x ON x.id = r.buyer_id
    WHERE r.created_at >= (inicio::timestamp AT TIME ZONE 'America/Mexico_City') AND r.created_at < hasta
    GROUP BY pc.categoria_id
  ), ranking AS (
    SELECT t.tipo, c.nombre, c.slug, t.total,
      row_number() OVER (PARTITION BY t.tipo ORDER BY t.total DESC, c.nombre, c.id) AS puesto
    FROM totales t JOIN public.categories c ON c.id = t.categoria_id CROSS JOIN poblacion p
    WHERE actividad_panel_privada.conteo_publicable(t.personas, p.cantidad) IS NOT NULL
  ), listas AS (
    SELECT tipo, jsonb_agg(jsonb_build_object('categoria', nombre, 'slug', slug, 'total', total) ORDER BY puesto) AS filas
    FROM ranking WHERE puesto <= 10 GROUP BY tipo
  ), tipos(tipo, desde) AS (
    VALUES ('inicio', primer_dia_inicio), ('buscadas', primer_dia), ('solicitadas', inicio), ('publicadas', primer_dia)
  )
  SELECT jsonb_object_agg(t.tipo,
    CASE WHEN t.desde IS NULL THEN jsonb_build_object('estado', 'sin_medicion')
      WHEN t.desde >= fin THEN jsonb_build_object('estado', 'recopilando', 'inicio', t.desde)
      ELSE jsonb_build_object('estado', 'disponible', 'inicio', t.desde, 'fin', fin, 'filas', coalesce(l.filas, '[]'::jsonb))
    END) INTO resultado FROM tipos t LEFT JOIN listas l USING (tipo);

  RETURN resultado;
END;
$$;

CREATE OR REPLACE FUNCTION actividad_panel_privada.interacciones_evento_de_estadisticas(codigo text) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT SET search_path = '' AS $$
  SELECT codigo COLLATE "C" ~ '\Abuscar:(ejecutar_busqueda|aplicar_filtros|abrir_publicacion)\Z'
    OR codigo COLLATE "C" ~ '\Achat:(abrir_confirmacion_venta|enviar_propuesta_venta|aceptar_intencion_venta|rechazar_intencion_compra|confirmar_comprador|confirmar_vendedor|cancelar_operacion|proponer_condiciones_venta)\Z'
    OR codigo COLLATE "C" ~ '\Acomunidades:(comentar_comunidad|reaccion_comunidad|publicar_post_comunidad|crear_invitacion|copiar_invitacion|whatsapp_invitacion|qr_invitacion|revocar_invitacion|asistir_evento|quitar_asistencia_evento|como_llegar_evento|calendario_evento|crear_evento|editar_evento|cancelar_evento|ver_asistentes_evento)\Z'
    OR codigo COLLATE "C" ~ '\Ainicio:(explorar_mapa|ir_solicitudes|ir_comunidades|ver_todas_categorias|quitar_filtro_categoria)\Z'
    OR codigo COLLATE "C" ~ '\Amapa:(limpiar_busqueda|ver_busqueda|ver_zonas|ocultar_zonas|seleccionar_zona|ver_area)\Z'
    OR codigo COLLATE "C" ~ '\Asolicitudes:(abrir_crear_solicitud|abrir_oferta|enviar_oferta|aceptar_y_chatear)\Z'
    OR codigo COLLATE "C" ~ '\Atienda:abrir_enlace_externo\Z';
$$;

REVOKE ALL ON FUNCTION actividad_panel_privada.interacciones_evento_de_estadisticas(text),
  public.registrar_categoria_inicio_panel(text, uuid, uuid),
  public.obtener_estadisticas_categorias()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.registrar_categoria_inicio_panel(text, uuid, uuid),
  public.obtener_estadisticas_categorias()
  TO authenticated;

UPDATE actividad_panel_privada.interacciones_eventos
SET evento = evento_original_estadisticas, evento_original_estadisticas = NULL
WHERE evento_original_estadisticas IS NOT NULL
  AND actividad_panel_privada.interacciones_evento_de_estadisticas(evento_original_estadisticas);

COMMIT;
