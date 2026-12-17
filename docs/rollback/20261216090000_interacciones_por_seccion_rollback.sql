-- Retira el reporte por sección y limita la captura y la consulta individual a los códigos originales.
-- Se conservan eventos, exclusiones, purga y el corte semanal para proteger los datos ya publicados.
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION IF EXISTS public.obtener_interacciones_secciones_panel();
DROP FUNCTION IF EXISTS public.puede_capturar_interacciones_panel();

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
COMMIT;
