-- Reversion de 20261223235600_pagos_por_vencer. Se corre a mano, como postgres.
--
-- Quita pagos_por_vencer: una orden sin pagar vuelve a vencer sin que nadie pregunte antes como va su pago. Primero se
-- publica el pagos-trabajador anterior: el nuevo la llama, y sin ella contesta con error y no deja latido.
--
-- Sin BEGIN/COMMIT a proposito: scripts/test-pago-al-recibir-sql.ts la corre dentro de su propia
-- transaccion. En psql, envolverla en BEGIN; ... COMMIT;.

SET LOCAL lock_timeout = '5s';

DROP FUNCTION IF EXISTS public.pagos_por_vencer(integer);
