-- Reversión de 20261229001600_que_era_lo_guardado.sql.
-- La web que la usa sigue abriendo Favoritos sin ella: lo que ya no se puede ver vuelve a salir como «Publicación no
-- disponible». La regla se va después de la función, y las otras reglas de lo guardado se quedan como están.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION IF EXISTS public.titulos_de_mis_guardados();
DROP POLICY IF EXISTS "Se guarda lo que se ve" ON public.favorites;
DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261229001600';
NOTIFY pgrst, 'reload schema';

COMMIT;
