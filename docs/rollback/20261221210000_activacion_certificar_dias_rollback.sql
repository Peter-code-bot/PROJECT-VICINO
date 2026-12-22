-- Vuelve a la certificación a mano. Conserva los días certificados y los cortes ya
-- cerrados. El panel web tolera que la respuesta deje de traer certificacion.
-- Si una migración posterior cambió obtener_activacion_panel(), no la corras: la pisaría.
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $$
BEGIN
  IF to_regprocedure('cron.unschedule(text)') IS NOT NULL AND to_regclass('cron.job') IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'vicino-certificar-activacion-panel') THEN
      PERFORM cron.unschedule('vicino-certificar-activacion-panel');
    END IF;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.obtener_activacion_panel() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  inicio_cohorte date := actividad_panel_privada.activacion_inicio_cohorte();
  cohorte actividad_panel_privada.activacion_cohortes%ROWTYPE;
  respuesta jsonb;
BEGIN
  IF NOT actividad_panel_privada.es_admin_aal2() THEN
    RAISE EXCEPTION 'No autorizado' USING ERRCODE = '42501';
  END IF;

  respuesta := jsonb_build_object('inicio', to_char(inicio_cohorte, 'YYYY-MM-DD'),
    'fin', to_char(inicio_cohorte + 7, 'YYYY-MM-DD'));

  IF NOT coalesce(inicio_cohorte >= actividad_panel_privada.activacion_dia_inicial(), false) THEN
    RETURN respuesta || jsonb_build_object('estado', 'sin_medicion');
  END IF;

  SELECT * INTO cohorte FROM actividad_panel_privada.activacion_cohortes WHERE inicio = inicio_cohorte;
  IF FOUND THEN
    IF cohorte.invalidada_en IS NOT NULL THEN
      RETURN respuesta || jsonb_build_object('estado', 'cobertura_parcial');
    END IF;
    respuesta := respuesta || jsonb_build_object('estado', cohorte.estado);
    IF cohorte.estado = 'disponible' THEN
      respuesta := respuesta || jsonb_build_object('activadas', cohorte.activadas, 'altas', cohorte.altas);
    END IF;
    RETURN respuesta;
  END IF;

  RETURN respuesta || jsonb_build_object('estado', CASE WHEN EXISTS (
    SELECT 1 FROM actividad_panel_privada.activacion_cobertura WHERE dia >= inicio_cohorte AND dia < inicio_cohorte + 14
  ) THEN 'cobertura_parcial' ELSE 'sin_medicion' END);
END;
$$;

DROP FUNCTION IF EXISTS actividad_panel_privada.activacion_estado_certificacion();
DROP FUNCTION IF EXISTS actividad_panel_privada.activacion_certificar_dias();
DROP FUNCTION IF EXISTS actividad_panel_privada.activacion_dias_pendientes();
DROP FUNCTION IF EXISTS actividad_panel_privada.activacion_revisar_dia(date);
COMMIT;
