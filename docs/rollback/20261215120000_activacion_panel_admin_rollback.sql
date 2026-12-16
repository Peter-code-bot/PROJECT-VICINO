-- Revertir primero el despliegue web que marca los avisos de cita.
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $$
BEGIN
  IF to_regprocedure('cron.unschedule(text)') IS NOT NULL AND to_regclass('cron.job') IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'vicino-purgar-activacion-panel') THEN
      PERFORM cron.unschedule('vicino-purgar-activacion-panel');
    END IF;
  END IF;
END;
$$;
DROP FUNCTION public.obtener_activacion_panel();
DROP TRIGGER activacion_registrar_publicacion ON public.products_services;
DROP FUNCTION actividad_panel_privada.activacion_registrar_publicacion();
DROP FUNCTION actividad_panel_privada.activacion_cerrar_cohorte();
DROP FUNCTION actividad_panel_privada.activacion_atestar_dia(date);
DROP FUNCTION actividad_panel_privada.activacion_habilitar_captura(boolean);
DROP FUNCTION actividad_panel_privada.activacion_purgar();
DROP FUNCTION actividad_panel_privada.activacion_dia_inicial();
DROP FUNCTION actividad_panel_privada.activacion_inicio_cohorte();
DROP TABLE actividad_panel_privada.activacion_cohortes, actividad_panel_privada.activacion_primera_publicacion,
  actividad_panel_privada.activacion_cobertura, actividad_panel_privada.activacion_configuracion;
ALTER TABLE public.messages DROP COLUMN es_aviso_automatico;
COMMIT;
