-- Restaurar antes el despliegue web anterior o su fallback de presencia.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.obtener_presencia_panel() RETURNS jsonb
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

CREATE OR REPLACE FUNCTION actividad_panel_privada.purgar_presencia() RETURNS void
LANGUAGE sql SET search_path = '' AS $$
  DELETE FROM actividad_panel_privada.presencia WHERE vista_en < statement_timestamp() - interval '2 hours';
$$;


DROP FUNCTION public.actualizar_presencia_panel(uuid, integer, boolean);
DROP TABLE actividad_panel_privada.presencia_sesiones;
COMMIT;
