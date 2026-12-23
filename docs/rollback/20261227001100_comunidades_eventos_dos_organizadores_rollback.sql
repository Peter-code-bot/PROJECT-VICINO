-- Reversión de 20261227001100_comunidades_eventos_dos_organizadores.sql.
-- La web que la usa guarda con editar_evento_comunidad si no la encuentra, así que no hay que publicar nada antes. No
-- toca datos: los eventos se quedan como estén.

BEGIN;

DROP FUNCTION IF EXISTS public.editar_evento_comunidad_v2(uuid, text, timestamptz, text, text, timestamptz, text, double precision, double precision, text, integer, jsonb);
DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261227001100';

NOTIFY pgrst, 'reload schema';

COMMIT;
