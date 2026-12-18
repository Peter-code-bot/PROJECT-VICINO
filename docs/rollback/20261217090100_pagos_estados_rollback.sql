-- Reversion de 20261217090100_pagos_estados. Se corre a mano, como postgres.
--
-- Antes, correr las reversas de 20261217090200..20261217090600, de la mas nueva
-- a la mas vieja: sus RPC llaman a estas internas.
--
-- Quita el disparador pagos_guardia_venta_protegida y las internas de la
-- maquina de estados. No toca datos. Sin la guardia, una venta 'protegido'
-- vuelve a confirmarse o cancelarse por los caminos de siempre: correr esta
-- reversa solo sin ordenes vivas, o junto con la de 20261217090000.
--
-- Sin BEGIN/COMMIT a proposito: scripts/test-pago-al-recibir-sql.ts la corre
-- dentro de su propia transaccion. En psql, envolverla en BEGIN; ... COMMIT;.
--
-- Para volver a aplicar la migracion despues, quitar su fila del registro:
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261217090100';

SET LOCAL lock_timeout = '5s';

DROP TRIGGER IF EXISTS pagos_guardia_venta_protegida ON public.sale_confirmations;
DROP FUNCTION IF EXISTS public.pagos_guardia_venta_protegida();
DROP FUNCTION IF EXISTS public.pagos_cambiar_estado(uuid, text, text, text, uuid, jsonb);
DROP FUNCTION IF EXISTS public.pagos_venta_con_orden_viva(uuid);
DROP FUNCTION IF EXISTS public.pagos_hmac_codigo(uuid, text, text);
DROP FUNCTION IF EXISTS public.pagos_aviso_chat(uuid, text);
DROP FUNCTION IF EXISTS public.pagos_alertar(text, uuid, uuid, jsonb);
DROP FUNCTION IF EXISTS public.pagos_transicion_valida(text, text);
