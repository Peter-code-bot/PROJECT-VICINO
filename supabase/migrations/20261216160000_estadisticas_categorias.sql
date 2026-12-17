-- Rankings de categorías para hasta siete días civiles completos de CDMX.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE actividad_panel_privada.interacciones_configuracion
  ADD COLUMN IF NOT EXISTS categorias_desde timestamptz;
UPDATE actividad_panel_privada.interacciones_configuracion SET categorias_desde = statement_timestamp() WHERE id;

ALTER TABLE actividad_panel_privada.interacciones_eventos
  ADD COLUMN IF NOT EXISTS categoria_id uuid REFERENCES public.categories(id) ON DELETE SET NULL;

CREATE FUNCTION actividad_panel_privada.categoria_de_publicacion() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  SELECT p.categoria_id INTO NEW.categoria_id FROM public.products_services p WHERE p.id = NEW.publicacion_id;
  RETURN NEW;
END;
$$;
CREATE TRIGGER interacciones_categoria_publicada
  BEFORE INSERT ON actividad_panel_privada.interacciones_eventos
  FOR EACH ROW WHEN (NEW.evento = 'publicar:publicacion_creada')
  EXECUTE FUNCTION actividad_panel_privada.categoria_de_publicacion();

CREATE FUNCTION public.registrar_busqueda_categoria_panel(p_categoria text, p_sesion_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  actor uuid := auth.uid();
  instante timestamptz := statement_timestamp();
  inicio timestamptz := date_trunc('day', instante, 'America/Mexico_City');
  categoria uuid;
  nuevo_evento uuid;
BEGIN
  IF p_sesion_id IS NULL OR actor IS NULL OR NOT public.puede_capturar_interacciones_panel() THEN
    RETURN false;
  END IF;
  IF p_categoria IS NULL OR length(p_categoria) > 100 THEN RETURN false; END IF;
  SELECT c.id INTO categoria FROM public.categories c WHERE c.slug = p_categoria AND c.activo IS TRUE;
  IF categoria IS NULL THEN RETURN false; END IF;

  -- Mismo orden de bloqueo y límite por cuenta del registrador de sesiones.
  PERFORM 1 FROM actividad_panel_privada.interacciones_configuracion WHERE id FOR SHARE;
  IF NOT public.puede_capturar_interacciones_panel() THEN RETURN false; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('panel:interacciones:' || actor::text, 0));
  IF EXISTS (SELECT 1 FROM actividad_panel_privada.interacciones_eventos e
      WHERE e.actor_id = actor AND e.evento = 'buscar:filtro' AND e.sesion_id = p_sesion_id
        AND e.categoria_id = categoria AND e.ocurrio_en >= inicio) THEN
    RETURN true;
  END IF;

  nuevo_evento := gen_random_uuid();
  IF NOT public.registrar_interaccion_panel(p_sesion_id, nuevo_evento, 'buscar:filtro') THEN RETURN false; END IF;
  UPDATE actividad_panel_privada.interacciones_eventos e SET categoria_id = categoria
    WHERE e.actor_id = actor AND e.evento_id = nuevo_evento;
  RETURN true;
END;
$$;

CREATE FUNCTION public.obtener_estadisticas_categorias() RETURNS jsonb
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

REVOKE ALL ON FUNCTION actividad_panel_privada.categoria_de_publicacion(),
  public.registrar_busqueda_categoria_panel(text, uuid), public.obtener_estadisticas_categorias()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.registrar_busqueda_categoria_panel(text, uuid),
  public.obtener_estadisticas_categorias() TO authenticated;

COMMIT;
