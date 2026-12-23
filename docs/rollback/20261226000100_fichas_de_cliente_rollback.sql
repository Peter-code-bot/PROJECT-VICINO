-- Reversión de 20261226000100_fichas_de_cliente.sql.
-- Antes hay que publicar una web sin etiquetas de cliente. Borra las que la gente haya guardado: no se recuperan.
-- Los avisos que ya están en la campana se quedan.

BEGIN;

SELECT cron.unschedule('recordatorios-de-cliente');
DROP FUNCTION public.avisar_recordatorios_de_cliente();
DROP TABLE public.fichas_de_cliente;
DROP FUNCTION public.etiquetas_de_cliente_validas(text[]);
DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261226000100';

NOTIFY pgrst, 'reload schema';

COMMIT;
