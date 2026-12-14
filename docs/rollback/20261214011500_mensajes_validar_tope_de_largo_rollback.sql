-- Reversion de 20261214011500_mensajes_validar_tope_de_largo.sql
--
-- Un VALIDATE CONSTRAINT no se deshace: ningun ALTER TABLE vuelve a marcar un
-- CHECK como NOT VALID. Tampoco hace falta, porque validado o no, el tope se
-- exige igual en cada INSERT y UPDATE de messages. Validarlo solo reviso las
-- filas de antes. Esta reversion deja el CHECK validado y solo borra la fila
-- del ledger, para que scripts/apply-migration.mjs pueda volver a aplicar la
-- migracion (se niega a reaplicar una version). Con el CHECK ya validado,
-- reaplicarla no hace nada.
--
-- Para quitar el tope de largo, validado o no, esta la reversion de
-- 20261214004500: docs/rollback/20261214004500_mensajes_largo_y_ritmo_rollback.sql
-- Si se revierte esa, correr antes esta. Si no, al reaplicar 20261214004500 el
-- tope vuelve NOT VALID y el ledger sigue diciendo que ya esta validado.
--
-- Correr en el SQL Editor como postgres.
BEGIN;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261214011500';

COMMIT;
