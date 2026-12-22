-- Reversión de 20261223235900_mensajes_lectura_por_columnas: authenticated vuelve a leer messages entera.
--
-- No toca mensajes, políticas ni el permiso de escribir. La web funciona igual con y sin esto.
-- Se aplica a mano y entera.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Quitar el permiso de tabla borra también los de cada columna; al devolverlo valen otra vez para todas.
REVOKE SELECT ON public.messages FROM authenticated;
GRANT SELECT ON public.messages TO authenticated;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261223235900';
COMMIT;
