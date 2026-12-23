-- Reversión de 20261227000300_avisos_de_venta_por_confirmar.sql.
-- La web se queda como esté. Los avisos y los mensajes ya escritos se quedan; las ventas siguen venciendo a las 72 horas.
-- Si después se vuelve a aplicar, una venta que ya tuvo su recordatorio y sigue por confirmar recibe otro.

BEGIN;

SELECT cron.unschedule('ventas-por-confirmar');
DROP FUNCTION public.avisar_ventas_por_confirmar();
ALTER TABLE public.sale_confirmations DROP COLUMN aviso_por_vencer_at, DROP COLUMN aviso_vencida_at;
DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261227000300';

NOTIFY pgrst, 'reload schema';

COMMIT;
