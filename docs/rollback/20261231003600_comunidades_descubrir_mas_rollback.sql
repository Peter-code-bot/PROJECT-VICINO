-- Reversión de 20261231003600_comunidades_descubrir_mas.sql.
-- No hace falta revertir la web: sin esta función enseña las primeras 30, y «Ver más» dice que no se pudo. No toca filas.
-- Se corre entera, a mano, como postgres. Se puede correr dos veces.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION IF EXISTS public.descubrir_mas_comunidades(double precision, double precision, integer);

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231003600';
NOTIFY pgrst, 'reload schema';

COMMIT;
