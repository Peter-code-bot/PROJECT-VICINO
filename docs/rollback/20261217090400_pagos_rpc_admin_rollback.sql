-- Reversion de 20261217090400_pagos_rpc_admin. Se corre a mano, como postgres.
--
-- Antes, correr las reversas de 20261217090500 y 20261217090600, de la mas
-- nueva a la mas vieja.
--
-- Quita las seis RPC de admin y su interna pagos_exigir_admin. No toca datos:
-- lo que escribieron (audit_log, reclamos, alertas, operaciones) se queda. Sin
-- ellas /admin/pagos falla: apagar antes PAGOS_HABILITADO.
--
-- Sin BEGIN/COMMIT a proposito: scripts/test-pago-al-recibir-sql.ts la corre
-- dentro de su propia transaccion. En psql, envolverla en BEGIN; ... COMMIT;.

SET LOCAL lock_timeout = '5s';

DROP FUNCTION IF EXISTS public.pagos_atender_alerta(uuid, uuid, text);
DROP FUNCTION IF EXISTS public.pagos_resolver_disputa(uuid, uuid, text, text, integer);
DROP FUNCTION IF EXISTS public.pagos_resolver_captura_fallida(uuid, uuid, text, text);
DROP FUNCTION IF EXISTS public.resolver_reclamo_orden(uuid, uuid, text, text, integer);
DROP FUNCTION IF EXISTS public.pagos_desvincular_cuenta(uuid, uuid, text);
DROP FUNCTION IF EXISTS public.pagos_habilitar_vendedor_piloto(uuid, uuid, boolean, text);
DROP FUNCTION IF EXISTS public.pagos_exigir_admin(uuid, text);
