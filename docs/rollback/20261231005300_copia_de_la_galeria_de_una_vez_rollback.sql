-- Reversión de 20261231005300_copia_de_la_galeria_de_una_vez.sql.
-- No hace falta cambiar la web: sin la función escribe la copia de la galería como antes. Lo ya copiado se queda.
-- Se corre a mano como postgres, entera. Se puede correr dos veces.

BEGIN;

DROP FUNCTION IF EXISTS public.copiar_galeria_de_publicacion(uuid);
DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231005300';

NOTIFY pgrst, 'reload schema';

COMMIT;
