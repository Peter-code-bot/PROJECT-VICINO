-- Reversion de 20261231002300_cuatro_funciones_que_faltaban_escritas.sql.
-- La migracion no cambio nada donde las funciones ya existian, asi que no hay nada que deshacer en ellas: solo se quita de la lista de
-- aplicadas. No se borran, porque ya estaban antes y la ficha de una publicacion usa una. Se corre a mano como postgres.

BEGIN;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231002300';

COMMIT;
