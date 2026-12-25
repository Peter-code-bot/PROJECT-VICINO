-- Reversión de Fase 3 de Estadísticas. Conserva eventos almacenados de las 6 claves nuevas
-- en evento_original_estadisticas y restaura el cuerpo de obtener_estadisticas_categorias() de 20261216160000.
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION IF EXISTS public.registrar_categoria_inicio_panel(text, uuid, uuid);

CREATE OR REPLACE FUNCTION public.obtener_estadisticas_categorias() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  fin date := (statement_timestamp() AT TIME ZONE 'America/Mexico_City')::date;
  inicio date := fin - 7;
  hasta timestamptz := fin::timestamp AT TIME ZONE 'America/Mexico_City';
  captura_local timestamp;
  primer_dia date;
  resultado jsonb;
BEGIN
  IF NOT actividad_panel_privada.es_admin_aal2() OR (auth.jwt()->>'is_anonymous') = 'true' THEN
    RAISE EXCEPTION 'Acceso denegado' USING ERRCODE = '42501';
  END IF;

  SELECT greatest(captura_en, categorias_desde) AT TIME ZONE 'America/Mexico_City' INTO captura_local
    FROM actividad_panel_privada.interacciones_configuracion
    WHERE id AND captura_en <= statement_timestamp() AND categorias_desde IS NOT NULL;
  IF captura_local IS NOT NULL THEN
    primer_dia := greatest(inicio, captura_local::date + (captura_local::time <> time '00:00')::int);
  END IF;

  WITH externas AS MATERIALIZED (
    SELECT id FROM actividad_panel_privada.interacciones_cuentas_externas
  ), poblacion AS (
    SELECT count(*) AS cantidad FROM externas
  ), totales AS (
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
    VALUES ('buscadas', primer_dia), ('solicitadas', inicio), ('publicadas', primer_dia)
  )
  SELECT jsonb_object_agg(t.tipo,
    CASE WHEN t.desde IS NULL THEN jsonb_build_object('estado', 'sin_medicion')
      WHEN t.desde >= fin THEN jsonb_build_object('estado', 'recopilando', 'inicio', t.desde)
      ELSE jsonb_build_object('estado', 'disponible', 'inicio', t.desde, 'fin', fin, 'filas', coalesce(l.filas, '[]'::jsonb))
    END) INTO resultado FROM tipos t LEFT JOIN listas l USING (tipo);

  RETURN resultado;
END;
$$;

REVOKE ALL ON FUNCTION public.obtener_estadisticas_categorias()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.obtener_estadisticas_categorias() TO authenticated;

LOCK TABLE actividad_panel_privada.interacciones_eventos IN SHARE ROW EXCLUSIVE MODE;
UPDATE actividad_panel_privada.interacciones_eventos
SET evento_original_estadisticas = evento,
    evento = split_part(evento, ':', 1) || ':control_' || left(md5(evento), 8)
WHERE evento COLLATE "C" ~ '\Abuscar:(ejecutar_busqueda|aplicar_filtros|abrir_publicacion)\Z'
   OR evento COLLATE "C" ~ '\Ainicio:(ver_todas_categorias|quitar_filtro_categoria)\Z'
   OR evento COLLATE "C" ~ '\Atienda:abrir_enlace_externo\Z';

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

ALTER TABLE actividad_panel_privada.interacciones_configuracion
  DROP COLUMN IF EXISTS inicio_categorias_desde;

COMMIT;
