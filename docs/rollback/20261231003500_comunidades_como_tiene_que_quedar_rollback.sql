-- Reversión de 20261231003500_comunidades_como_tiene_que_quedar.sql.
-- No hace falta revertir la web: sin estas funciones usa las que alternan. No toca filas.
-- Se corre entera, a mano, como postgres. Se puede correr dos veces.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION IF EXISTS public.establecer_membresia_comunidad(uuid, boolean);
DROP FUNCTION IF EXISTS public.establecer_like_publicacion(uuid, boolean);

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231003500';
NOTIFY pgrst, 'reload schema';

COMMIT;
