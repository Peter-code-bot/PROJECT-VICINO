-- Reversión de 20261231002700_indices_para_borrar_en_cascada.sql.
-- Quita los índices. No hay que publicar nada antes ni después, y no toca una sola fila. Se puede correr dos veces.

BEGIN;

SET LOCAL lock_timeout = '5s';

DROP INDEX IF EXISTS public.idx_messages_sale_confirmation_id;
DROP INDEX IF EXISTS public.idx_sale_confirmations_chat_id;
DROP INDEX IF EXISTS public.idx_loyalty_programs_seller_id;
DROP INDEX IF EXISTS public.idx_loyalty_events_actor_id;
DROP INDEX IF EXISTS public.idx_loyalty_redemptions_confirmed_by;
DROP INDEX IF EXISTS public.idx_loyalty_redemptions_event_id;
DROP INDEX IF EXISTS public.idx_wallet_update_jobs_membership_id;
DROP INDEX IF EXISTS public.idx_canales_whatsapp_conectado_por;
DROP INDEX IF EXISTS public.idx_estados_huerfanos_whatsapp_negocio_id;
DROP INDEX IF EXISTS redes_privadas.idx_habilitados_habilitado_por;
DROP INDEX IF EXISTS redes_privadas.idx_llaves_canal_whatsapp_id;
DROP INDEX IF EXISTS redes_privadas.idx_llaves_canal_meta_id;
DROP INDEX IF EXISTS actividad_panel_privada.idx_interacciones_accesos_admin_id;
DROP INDEX IF EXISTS actividad_panel_privada.idx_interacciones_accesos_usuario_id;
DROP INDEX IF EXISTS metricas_privadas.idx_auditoria_actor;
DROP INDEX IF EXISTS metricas_privadas.idx_contextos_comprador;
DROP INDEX IF EXISTS metricas_privadas.idx_contextos_vendedor;
DROP INDEX IF EXISTS metricas_privadas.idx_contextos_publicacion_id;
DROP INDEX IF EXISTS metricas_privadas.idx_episodios_publicacion_id;
DROP INDEX IF EXISTS metricas_privadas.idx_hechos_publicacion_id;
DROP INDEX IF EXISTS metricas_privadas.idx_hechos_contexto_id;
DROP INDEX IF EXISTS metricas_privadas.idx_senales_sesion_id;
DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231002700';

COMMIT;
