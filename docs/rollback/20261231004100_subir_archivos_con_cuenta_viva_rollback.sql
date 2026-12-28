-- Reversion de 20261231004100_subir_archivos_con_cuenta_viva.sql.
-- Quita la regla y su funcion. Las reglas de cada bucket no cambian y ningun archivo se toca. La web no cambia.
-- Se corre a mano como postgres, entera; se puede repetir.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP POLICY IF EXISTS subir_con_cuenta_viva ON storage.objects;
DROP FUNCTION IF EXISTS vicino_private.mi_cuenta_existe();

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231004100';

COMMIT;
