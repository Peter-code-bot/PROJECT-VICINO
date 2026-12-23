-- Reversión de 20261227000300_avisos_de_venta_por_confirmar.sql.
-- La web se queda como esté. Los avisos y los mensajes ya escritos se quedan; las ventas siguen venciendo a las 72 horas.
-- Las dos columnas también se quedan: dicen qué se avisó ya, y así, al volver a aplicarla, nadie recibe lo mismo dos veces.

BEGIN;

SELECT cron.unschedule('ventas-por-confirmar');
DROP FUNCTION public.avisar_ventas_por_confirmar();
DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261227000300';

NOTIFY pgrst, 'reload schema';

COMMIT;
