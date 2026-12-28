-- Reversion de 20261231007000_documentos_con_constancia_guardada.sql.
-- Quita las dos reglas. Las demas del bucket no cambian, ningun archivo ni constancia se toca, y la web no cambia.
-- Se corre a mano como postgres, entera; se puede repetir.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP POLICY IF EXISTS documentos_con_constancia ON storage.objects;
DROP POLICY IF EXISTS documentos_con_constancia_al_cambiar ON storage.objects;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231007000';

COMMIT;
