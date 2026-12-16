-- Reversion de 20261216140200_pagos_rpc_cliente. Se corre a mano, como postgres.
--
-- Antes, correr las reversas de 20261216140300..20261216140600, de la mas nueva
-- a la mas vieja: sus RPC llaman a pagos_bloquear_orden y pagos_crear_operacion.
--
-- Quita las siete RPC de cliente y sus internas. No toca datos: las ordenes,
-- codigos, operaciones y reclamos se quedan. Las pantallas y las Edge
-- Functions que las llaman responden error hasta volver a aplicar la migracion.
--
-- Sin BEGIN/COMMIT a proposito: scripts/test-pago-al-recibir-sql.ts la corre
-- dentro de su propia transaccion. En psql, envolverla en BEGIN; ... COMMIT;.
--
-- Para volver a aplicar la migracion despues, quitar su fila del registro:
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261216140200';

SET LOCAL lock_timeout = '5s';

DROP FUNCTION IF EXISTS public.responder_reclamo_orden(uuid, text);
DROP FUNCTION IF EXISTS public.abrir_reclamo_orden(uuid, text, text, text[]);
DROP FUNCTION IF EXISTS public.cancelar_orden(uuid, text);
DROP FUNCTION IF EXISTS public.validar_codigo_entrega(uuid, text);
DROP FUNCTION IF EXISTS public.revelar_codigo_entrega(uuid);
DROP FUNCTION IF EXISTS public.crear_orden_protegida(uuid);
DROP FUNCTION IF EXISTS public.pagos_puede_ofrecer(uuid);
DROP FUNCTION IF EXISTS public.pagos_crear_operacion(uuid, text, integer, uuid, interval);
DROP FUNCTION IF EXISTS public.pagos_motivo_no_elegible(uuid);
DROP FUNCTION IF EXISTS public.pagos_bloquear_orden(uuid);
