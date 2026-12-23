-- Reversion de 20261222235500_bandeja_meta.sql
--
-- BORRA todas las conversaciones y mensajes de Instagram y Messenger. No toca
-- WhatsApp ni el chat de VICINO. Antes: apagar NEXT_PUBLIC_VICINO_BANDEJA_META y
-- publicar, para que la app deje de consultar estas tablas.
--
-- Para solo detener una cuenta no hace falta nada de esto: se pausa o se
-- desconecta desde /admin/redes.
--
-- Tambien quita la version del ledger, para poder aplicarla de nuevo. Se corre a
-- mano como postgres, entera. Se puede correr dos veces.

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $do$
DECLARE
  v_job TEXT;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    FOR v_job IN
      SELECT jobname FROM cron.job
       WHERE jobname IN ('purgar-eventos-webhook-meta', 'purgar-mensajes-meta', 'purgar-conversaciones-meta')
    LOOP
      PERFORM cron.unschedule(v_job);
    END LOOP;
  END IF;
END $do$;

DROP FUNCTION IF EXISTS public.eliminar_canal_meta(UUID);
DROP FUNCTION IF EXISTS public.cambiar_estado_canal_meta(UUID, BOOLEAN);
DROP FUNCTION IF EXISTS public.conectar_canal_meta(UUID, TEXT, TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.guardar_perfil_conversacion_meta(UUID, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.marcar_leida_conversacion_meta(UUID);
DROP FUNCTION IF EXISTS public.cerrar_envio_meta(UUID, TEXT, INTEGER, TEXT);
DROP FUNCTION IF EXISTS public.preparar_envio_meta(UUID, TEXT);
DROP FUNCTION IF EXISTS public.ingerir_webhook_meta(TEXT, TEXT);
DROP FUNCTION IF EXISTS public.meta_ingerir_evento(TEXT, TEXT, JSONB);
DROP FUNCTION IF EXISTS public.meta_anotar_saliente(UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ);
DROP FUNCTION IF EXISTS public.meta_aplicar_marcas(UUID);
DROP FUNCTION IF EXISTS public.meta_refrescar_conversacion(UUID, TIMESTAMPTZ);
DROP FUNCTION IF EXISTS public.meta_tipo_de_mensaje(JSONB);
DROP FUNCTION IF EXISTS public.meta_momento(TEXT);
DROP FUNCTION IF EXISTS public.meta_texto(TEXT);

DROP TABLE IF EXISTS public.eventos_webhook_meta;
DROP TABLE IF EXISTS public.mensajes_meta;
DROP TABLE IF EXISTS public.conversaciones_meta;
DROP TABLE IF EXISTS public.canales_meta;

DO $ledger$
BEGIN
  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    EXECUTE $q$DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261222235500'$q$;
  END IF;
END
$ledger$;

COMMIT;
