-- Reversion de 20261217090300_pagos_rpc_servicio. Se corre a mano, como postgres.
--
-- Antes, correr las reversas de 20261217090400..20261217090600, de la mas nueva
-- a la mas vieja: el admin y el cron usan estas funciones.
--
-- Quita las RPC de servicio y sus internas. No toca datos. Sin ellas las Edge
-- Functions de pagos (reserva, entrega, webhook, trabajador) fallan: apagar
-- antes PAGOS_HABILITADO y el job de cron del trabajador.
--
-- Sin BEGIN/COMMIT a proposito: scripts/test-pago-al-recibir-sql.ts la corre
-- dentro de su propia transaccion. En psql, envolverla en BEGIN; ... COMMIT;.
--
-- Para volver a aplicar la migracion despues, quitar su fila del registro:
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261217090300';

SET LOCAL lock_timeout = '5s';

DROP FUNCTION IF EXISTS public.pagos_purgar_eventos();
DROP FUNCTION IF EXISTS public.pagos_registrar_latido(jsonb);
DROP FUNCTION IF EXISTS public.vencer_ordenes();
DROP FUNCTION IF EXISTS public.pagos_tomar_operaciones(integer);
DROP FUNCTION IF EXISTS public.pagos_tomar_eventos(integer);
DROP FUNCTION IF EXISTS public.pagos_marcar_evento(uuid, boolean, text);
DROP FUNCTION IF EXISTS public.aplicar_evento_pago(jsonb);
DROP FUNCTION IF EXISTS public.pagos_registrar_evento(text, text, text, text, text, text, boolean);
DROP FUNCTION IF EXISTS public.registrar_resultado_operacion(uuid, text, jsonb, text);
DROP FUNCTION IF EXISTS public.pagos_datos_operacion(uuid);
DROP FUNCTION IF EXISTS public.pagos_datos_orden(uuid, uuid);
DROP FUNCTION IF EXISTS public.pagos_registrar_reserva(uuid, text);
DROP FUNCTION IF EXISTS public.pagos_iniciar_reserva(uuid, uuid);
DROP FUNCTION IF EXISTS public.pagos_actualizar_cuenta(text, text, text, boolean);
DROP FUNCTION IF EXISTS public.pagos_registrar_cuenta(uuid, text, text);
DROP FUNCTION IF EXISTS public.pagos_datos_cuenta(uuid);
DROP FUNCTION IF EXISTS public.pagos_reconciliar_pago(uuid, jsonb, text, uuid);
DROP FUNCTION IF EXISTS public.pagos_fuera_de_banda(uuid, text);
DROP FUNCTION IF EXISTS public.pagos_autorizar(uuid, timestamptz, text);
DROP FUNCTION IF EXISTS public.pagos_pago_valido(jsonb);
DROP FUNCTION IF EXISTS public.pagos_hint_seguro(text);
