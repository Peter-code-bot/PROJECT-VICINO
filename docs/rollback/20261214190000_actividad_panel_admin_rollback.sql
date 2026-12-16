-- Retira la presencia y las lecturas nuevas del panel.
BEGIN;

DO $cron$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'vicino-purgar-presencia-panel') THEN
      PERFORM cron.unschedule('vicino-purgar-presencia-panel');
    END IF;
  END IF;
END;
$cron$;

DROP FUNCTION IF EXISTS public.obtener_actividad_panel(date, date);
DROP FUNCTION IF EXISTS public.obtener_presencia_panel();
DROP FUNCTION IF EXISTS public.registrar_presencia_panel();

DROP FUNCTION IF EXISTS actividad_panel_privada.purgar_presencia();
DROP FUNCTION IF EXISTS actividad_panel_privada.acciones_diarias(timestamptz, timestamptz);
DROP FUNCTION IF EXISTS actividad_panel_privada.conteo_publicable(bigint, bigint);
DROP FUNCTION IF EXISTS actividad_panel_privada.es_admin_aal2();
DROP TABLE IF EXISTS actividad_panel_privada.presencia;
DROP TABLE IF EXISTS actividad_panel_privada.configuracion;
DROP SCHEMA IF EXISTS actividad_panel_privada;

COMMIT;
