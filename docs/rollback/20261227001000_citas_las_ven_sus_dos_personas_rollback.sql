-- Reversion de 20261227001000_citas_las_ven_sus_dos_personas: solo quita su renglon.
-- La regla se queda: en produccion ya estaba antes de esta migracion.
-- Se puede correr dos veces.

BEGIN;

DELETE FROM supabase_migrations.schema_migrations
 WHERE version = '20261227001000';

COMMIT;
