-- Reversion de 20261214004500_mensajes_largo_y_ritmo.sql
--
-- Quita de messages el limite de ritmo, el tope de 2000 caracteres y el indice
-- (autor_id, created_at). Los mensajes no se tocan. OJO: esto reabre los dos
-- huecos: un INSERT directo por PostgREST vuelve a meter textos de cualquier
-- largo y sin limite de ritmo.
--
-- Reversion parcial, si solo falla una pieza:
--   * El limite frena a quien no debia: solo los tres DROP del trigger y sus
--     funciones (el tope de largo se queda). Para mover los numeros (30 por
--     minuto, 300 por hora) no hace falta revertir: basta una migracion nueva
--     con CREATE OR REPLACE de vicino_guard.autor_supera_ritmo_de_mensajes.
--   * El tope estorba: solo el DROP CONSTRAINT.
--
-- Correr en el SQL Editor como postgres. Despues, si se quiere volver a aplicar
-- la migracion con scripts/apply-migration.mjs, hay que borrar su fila del
-- ledger (la herramienta se niega a reaplicar una version):
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261214004500';
BEGIN;

SET LOCAL lock_timeout = '5s';

DROP TRIGGER IF EXISTS ab_guard_message_rate_insert ON public.messages;
DROP FUNCTION IF EXISTS public.guard_message_rate_insert();
DROP FUNCTION IF EXISTS vicino_guard.autor_supera_ritmo_de_mensajes(uuid);
ALTER TABLE public.messages DROP CONSTRAINT IF EXISTS messages_texto_hasta_2000;
DROP INDEX IF EXISTS public.idx_messages_autor_created_at;

COMMIT;
