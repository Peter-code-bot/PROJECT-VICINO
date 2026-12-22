-- Reversion de 20261222220000_citas_solo_cambian_de_estado.sql
--
-- En produccion la funcion y el disparador estaban antes que la migracion, asi que revertirla
-- es quitar su fila del registro. No los quita: con la migracion o sin ella, una cita solo
-- cambia de estado.
--
-- Se corre a mano como postgres, entera. Se puede correr dos veces.

BEGIN;

DELETE FROM supabase_migrations.schema_migrations
 WHERE version = '20261222220000';

COMMIT;
