-- Reversión de 20261229000200_recordatorios_de_eventos.sql.
-- La web y send-push se quedan como estén. Los avisos ya escritos se quedan en la campana.
-- El disparador del teléfono también: sin la tarea nadie escribe el aviso nuevo, y las citas y las ofertas siguen sonando.
-- Y las tres columnas: dicen qué se recordó ya, y así, al volver a aplicarla, nadie recibe lo mismo dos veces.

BEGIN;

SELECT cron.unschedule('recordatorios-de-eventos');
DROP FUNCTION public.recordar_eventos_de_comunidad();
DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261229000200';

NOTIFY pgrst, 'reload schema';

COMMIT;
