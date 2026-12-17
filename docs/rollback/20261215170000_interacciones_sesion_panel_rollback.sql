-- Desactivar la captura y retirar la interfaz antes de borrar las interacciones,
-- las autorizaciones y el historial de accesos de esta entrega.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF to_regprocedure('cron.unschedule(text)') IS NOT NULL AND to_regclass('cron.job') IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'vicino-purgar-interacciones-panel') THEN
      PERFORM cron.unschedule('vicino-purgar-interacciones-panel');
    END IF;
  END IF;
END;
$$;

DROP FUNCTION IF EXISTS public.obtener_sesiones_cuenta_panel(text);
DROP FUNCTION IF EXISTS public.obtener_interacciones_panel();
DROP FUNCTION IF EXISTS public.registrar_interaccion_panel(uuid, uuid, text, uuid);
DROP FUNCTION IF EXISTS actividad_panel_privada.interacciones_purgar();
DROP VIEW IF EXISTS actividad_panel_privada.interacciones_cuentas_externas;
DROP TABLE IF EXISTS actividad_panel_privada.interacciones_eventos, actividad_panel_privada.interacciones_configuracion,
  actividad_panel_privada.interacciones_cobertura, actividad_panel_privada.interacciones_accesos,
  actividad_panel_privada.interacciones_autorizaciones;
DROP FUNCTION IF EXISTS actividad_panel_privada.interacciones_codigos();
COMMIT;
