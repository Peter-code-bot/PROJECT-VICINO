-- Reversión de 20261228000200_unidad_del_precio.sql.
-- No hace falta cambiar la web: sin la función enseña los precios sin unidad y se sigue publicando igual.
-- La columna se queda con lo que eligió cada quien, y sin la función nadie la ve: quitarla lo perdería.
-- Se puede correr dos veces.

BEGIN;

SET LOCAL lock_timeout = '5s';

DROP FUNCTION IF EXISTS public.unidades_de_precio(uuid[]);
DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261228000200';

NOTIFY pgrst, 'reload schema';

COMMIT;
