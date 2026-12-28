-- Reversion de 20261231005200_mensajes_whatsapp_lectura_por_columnas.sql.
-- La app vuelve a leer la tabla entera. No toca ningun mensaje, y la web funciona igual con esto o sin esto.
-- Se corre a mano como postgres, entera; se puede repetir.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- Quitar el permiso de la tabla se lleva tambien los de cada columna.
REVOKE SELECT ON TABLE public.mensajes_whatsapp FROM authenticated;
GRANT SELECT ON TABLE public.mensajes_whatsapp TO authenticated;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231005200';

COMMIT;
