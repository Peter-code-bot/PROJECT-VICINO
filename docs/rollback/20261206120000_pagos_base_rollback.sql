-- Reversion de 20261206120000_pagos_base. Se corre a mano, como postgres.
--
-- Antes, correr las reversas de 20261206120100..20261206120600, de la mas nueva
-- a la mas vieja: sus funciones y disparadores usan estas tablas y modo_cobro.
--
-- Borra las tablas de pagos CON sus datos (ordenes, bitacora, reclamos,
-- contracargos). Solo si no hubo pagos reales, o despues de respaldarlas.
--
-- Sin BEGIN/COMMIT a proposito: scripts/test-pago-al-recibir-sql.ts la corre
-- dentro de su propia transaccion para comprobar que deja la base como antes.
-- En el SQL Editor de Supabase el script entero corre como una sola
-- transaccion; en psql, envolverla en BEGIN; ... COMMIT;.
--
-- La llave de Vault pagos_codigo_llave se queda a proposito: borrarla invalida
-- los codigos de entrega vivos, y volver a aplicar la migracion la reutiliza.
-- Solo si nunca se uso, se borra a mano:
--   DELETE FROM vault.secrets WHERE name = 'pagos_codigo_llave';
--
-- Para volver a aplicar la migracion despues, quitar su fila del registro:
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261206120000';

SET LOCAL lock_timeout = '5s';

DROP INDEX IF EXISTS public.messages_unique_pago_aviso;
ALTER TABLE public.sale_confirmations DROP COLUMN IF EXISTS modo_cobro;

-- Hijas antes que madres; sin CASCADE, para que un objeto ajeno que dependa de
-- ellas haga fallar la reversa en vez de desaparecer en silencio.
DROP TABLE IF EXISTS public.pagos_alertas;
DROP TABLE IF EXISTS public.pagos_contracargos;
DROP TABLE IF EXISTS public.ordenes_reclamos;
DROP TABLE IF EXISTS public.pagos_operaciones;
DROP TABLE IF EXISTS public.ordenes_historial;  -- se lleva sus dos disparadores
DROP TABLE IF EXISTS public.ordenes_codigo_entrega;
DROP TABLE IF EXISTS public.ordenes_pago;
DROP TABLE IF EXISTS public.pagos_cuentas_vendedor;
DROP TABLE IF EXISTS public.pagos_eventos;
DROP TABLE IF EXISTS public.pagos_latido;
DROP TABLE IF EXISTS public.pagos_categorias;

DROP FUNCTION IF EXISTS public.pagos_historial_inmutable();
