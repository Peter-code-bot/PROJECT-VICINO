-- Reversión de 20261226000000_respuestas_rapidas.sql.
-- Antes hay que publicar una web sin respuestas rápidas. Borra las que la gente haya guardado: no se recuperan.

BEGIN;

DROP TABLE public.respuestas_rapidas;
DROP FUNCTION public.respuestas_rapidas_tope();
DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261226000000';

NOTIFY pgrst, 'reload schema';

COMMIT;
