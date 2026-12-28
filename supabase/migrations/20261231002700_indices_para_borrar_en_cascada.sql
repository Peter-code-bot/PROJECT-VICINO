-- Índices para las llaves que se recorren cuando se va una cuenta, una publicación, un chat, un mensaje o una venta.
--
-- Al irse una de esas filas, la base busca en cada tabla que la cita quién la nombraba. Sin un índice lee la tabla entera, una
-- vez por fila. Hoy son tablas chicas y casi no se nota; con más gente, dar de baja una cuenta tardaría cada vez más.
--
-- Las columnas que casi siempre van vacías llevan un índice parcial: la búsqueda siempre trae un valor.
--
-- LO QUE NO ENTRA, y por qué:
--   Ya lo tienen, aunque el revisor de Supabase no lo cuente porque es parcial o porque empieza por la misma columna y no trae las
--   demás: communities (organizador_id, organizador_verificado_por), community_events (post_id), community_join_requests
--   (resolved_by), community_post_pins (post_id), community_posts (parent_post_id), canales_meta (conectado_por),
--   conversaciones_meta y conversaciones_whatsapp (canal_id, unida_a), mensajes_meta y mensajes_whatsapp (conversacion_id,
--   enviado_por), messages (metricas_respuesta_a), sale_confirmations (purchase_intent_message_id), interacciones_eventos
--   (publicacion_id) y senales (exposicion_id).
--   No se recorren al irse nada de lo de arriba: communities.categoria_id, interacciones_eventos.categoria_id, legal_acceptances
--   (documento, version) y tokens_origen.codigo citan categorías, textos legales y campañas; pagos_alertas.orden_id y cuenta_id
--   citan órdenes y cuentas de pago, que se conservan.
--
-- ORDEN CON LA WEB: da igual. Mientras se crea cada índice, esa tabla no recibe escrituras; con su tamaño de hoy es un instante.
--
-- Sin BEGIN/COMMIT: la transacción la pone quien la aplica. Se puede repetir.
-- Reversión: docs/rollback/20261231002700_indices_para_borrar_en_cascada_rollback.sql. Prueba: scripts/test-indices-para-borrar-sql.ts.

SET LOCAL lock_timeout = '5s';

-- Una venta: el mensaje que la enseña en su chat.
CREATE INDEX IF NOT EXISTS idx_messages_sale_confirmation_id ON public.messages (sale_confirmation_id) WHERE sale_confirmation_id IS NOT NULL;

-- Un chat, que se va con cualquiera de sus dos personas.
CREATE INDEX IF NOT EXISTS idx_sale_confirmations_chat_id ON public.sale_confirmations (chat_id) WHERE chat_id IS NOT NULL;

-- Una cuenta: sus tarjetas de lealtad, lo que hizo en las de otros y los pases por poner al día.
CREATE INDEX IF NOT EXISTS idx_loyalty_programs_seller_id ON public.loyalty_programs (seller_id);
CREATE INDEX IF NOT EXISTS idx_loyalty_events_actor_id ON public.loyalty_events (actor_id) WHERE actor_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_loyalty_redemptions_confirmed_by ON public.loyalty_redemptions (confirmed_by) WHERE confirmed_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_loyalty_redemptions_event_id ON public.loyalty_redemptions (event_id) WHERE event_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_wallet_update_jobs_membership_id ON public.wallet_update_jobs (membership_id);

-- Una cuenta: sus bandejas y las llaves de sus redes.
CREATE INDEX IF NOT EXISTS idx_canales_whatsapp_conectado_por ON public.canales_whatsapp (conectado_por) WHERE conectado_por IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_estados_huerfanos_whatsapp_negocio_id ON public.estados_huerfanos_whatsapp (negocio_id);
CREATE INDEX IF NOT EXISTS idx_habilitados_habilitado_por ON redes_privadas.habilitados (habilitado_por) WHERE habilitado_por IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_llaves_canal_whatsapp_id ON redes_privadas.llaves (canal_whatsapp_id) WHERE canal_whatsapp_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_llaves_canal_meta_id ON redes_privadas.llaves (canal_meta_id) WHERE canal_meta_id IS NOT NULL;

-- Una cuenta o una publicación: lo que las estadísticas guardan de ella.
CREATE INDEX IF NOT EXISTS idx_interacciones_accesos_admin_id ON actividad_panel_privada.interacciones_accesos (admin_id);
CREATE INDEX IF NOT EXISTS idx_interacciones_accesos_usuario_id ON actividad_panel_privada.interacciones_accesos (usuario_id);
CREATE INDEX IF NOT EXISTS idx_auditoria_actor ON metricas_privadas.auditoria (actor);
CREATE INDEX IF NOT EXISTS idx_contextos_comprador ON metricas_privadas.contextos (comprador);
CREATE INDEX IF NOT EXISTS idx_contextos_vendedor ON metricas_privadas.contextos (vendedor);
CREATE INDEX IF NOT EXISTS idx_contextos_publicacion_id ON metricas_privadas.contextos (publicacion_id);
CREATE INDEX IF NOT EXISTS idx_episodios_publicacion_id ON metricas_privadas.episodios (publicacion_id);
CREATE INDEX IF NOT EXISTS idx_hechos_publicacion_id ON metricas_privadas.hechos (publicacion_id);
CREATE INDEX IF NOT EXISTS idx_hechos_contexto_id ON metricas_privadas.hechos (contexto_id) WHERE contexto_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_senales_sesion_id ON metricas_privadas.senales (sesion_id);
