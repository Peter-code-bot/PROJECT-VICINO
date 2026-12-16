-- Apagar la captura y retirar los RPC y datos del recorrido de compra.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF to_regprocedure('cron.unschedule(text)') IS NOT NULL
    AND to_regclass('cron.job') IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'vicino-purgar-recorrido-compra') THEN
      PERFORM cron.unschedule('vicino-purgar-recorrido-compra');
    END IF;
  END IF;
END;
$$;

DROP FUNCTION IF EXISTS public.registrar_toque_compra_panel(uuid, uuid);
DROP FUNCTION IF EXISTS public.registrar_chat_compra_panel(uuid, uuid);
DROP FUNCTION IF EXISTS public.obtener_recorrido_compra_panel();
DROP FUNCTION IF EXISTS actividad_panel_privada.compra_purgar();
DROP FUNCTION IF EXISTS actividad_panel_privada.compra_cerrar_cohorte();
DROP FUNCTION IF EXISTS actividad_panel_privada.compra_atestar_dia(date);
DROP FUNCTION IF EXISTS actividad_panel_privada.compra_habilitar_captura(boolean);
DROP FUNCTION IF EXISTS actividad_panel_privada.compra_inicio_cohorte();
DROP FUNCTION IF EXISTS actividad_panel_privada.compra_intencion(uuid, uuid);
DROP FUNCTION IF EXISTS actividad_panel_privada.compra_cuenta_externa(uuid);
DROP TABLE IF EXISTS actividad_panel_privada.compra_cohortes, actividad_panel_privada.compra_cobertura,
  actividad_panel_privada.compra_eventos, actividad_panel_privada.compra_configuracion;
COMMIT;
