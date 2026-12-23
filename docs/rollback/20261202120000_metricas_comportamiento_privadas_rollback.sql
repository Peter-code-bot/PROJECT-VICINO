-- Reversión de 20261202120000_metricas_comportamiento_privadas.sql.
-- Retira las métricas y sus metadatos. Conserva mensajes, chats, favoritos,
-- confirmaciones de venta, actividad diaria y RPC de dominio preexistentes.
-- En entornos sin pg_cron, retirar también la programación externa si existe.
BEGIN;

DO $cron$
BEGIN
  IF EXISTS(SELECT 1 FROM pg_extension WHERE extname='pg_cron') THEN
    IF EXISTS(SELECT 1 FROM cron.job WHERE jobname='vicino-purgar-metricas-comportamiento') THEN
      PERFORM cron.unschedule('vicino-purgar-metricas-comportamiento');
    END IF;
  END IF;
END $cron$;

DROP TRIGGER IF EXISTS metricas_baja_cuenta ON auth.users;
DROP TRIGGER IF EXISTS metricas_baja_publicacion ON public.products_services;
DROP TRIGGER IF EXISTS metricas_exclusion ON public.cuentas_internas;
DROP TRIGGER IF EXISTS metricas_venta ON public.sale_confirmations;
DROP TRIGGER IF EXISTS metricas_favorito ON public.favorites;
DROP TRIGGER IF EXISTS metricas_mensaje ON public.messages;
DROP TRIGGER IF EXISTS metricas_validar_contexto ON public.messages;

DROP FUNCTION IF EXISTS public.obtener_metricas_admin(integer);
DROP FUNCTION IF EXISTS public.obtener_metricas_vendedor(integer);
DROP FUNCTION IF EXISTS public.registrar_origen_alta(uuid);
DROP FUNCTION IF EXISTS public.preparar_origen_alta(text);
DROP FUNCTION IF EXISTS public.crear_contexto_consulta_metricas(uuid,uuid);
DROP FUNCTION IF EXISTS public.registrar_evento_comportamiento(text,uuid,text,uuid,uuid,uuid,integer);
DROP FUNCTION IF EXISTS public.iniciar_sesion_metricas(uuid);
DROP FUNCTION IF EXISTS public.iniciar_sesion_metricas(uuid,uuid);

ALTER TABLE public.messages DROP COLUMN IF EXISTS metricas_respuesta_a, DROP COLUMN IF EXISTS metricas_contexto_id;
DROP SCHEMA IF EXISTS metricas_privadas CASCADE;

COMMIT;
