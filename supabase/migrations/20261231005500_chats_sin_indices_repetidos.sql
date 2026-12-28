-- Dos índices de chats que ya no hacen falta: los de una sola columna.
--
-- idx_chats_comprador_recientes e idx_chats_vendedor_recientes (20261227000600) empiezan por la misma columna, así que contestan
-- lo mismo que idx_chats_comprador e idx_chats_vendedor, y además en el orden de la lista. Con los dos juegos, cada mensaje que
-- mueve un chat escribe de más. No cambia ninguna fila ni lo que se ve.
--
-- ORDEN CON LA WEB: da igual. La web no nombra índices.
--
-- FRENO. Los que se quedan tienen que estar, completos y empezando por esa columna; los que se quitan tienen que ser los de una
-- sola columna. Si no, no se quita nada.
--
-- Sin BEGIN/COMMIT: la transacción la pone quien la aplica. Se puede repetir.
-- Reversión: docs/rollback/20261231005500_chats_sin_indices_repetidos_rollback.sql. Va antes que la de 20261227000600.
-- Prueba: scripts/test-chats-sin-indices-repetidos-sql.ts

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v RECORD;
BEGIN
  FOR v IN SELECT * FROM (VALUES ('comprador_id', 'idx_chats_comprador'), ('vendedor_id', 'idx_chats_vendedor')) t(columna, viejo) LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_index i
                    WHERE i.indexrelid = to_regclass('public.' || v.viejo || '_recientes') AND i.indrelid = 'public.chats'::regclass
                      AND i.indisvalid AND i.indisready AND i.indpred IS NULL
                      AND pg_get_indexdef(i.indexrelid, 1, true) = v.columna) THEN
      RAISE EXCEPTION 'falta %_recientes, o no es el que se esperaba. No se quita nada.', v.viejo;
    END IF;
    IF to_regclass('public.' || v.viejo) IS NOT NULL
       AND pg_get_indexdef(to_regclass('public.' || v.viejo)) <> format('CREATE INDEX %s ON public.chats USING btree (%s)', v.viejo, v.columna) THEN
      RAISE EXCEPTION '% no es el que se esperaba. No se quita nada.', v.viejo;
    END IF;
  END LOOP;
END
$freno$;

DROP INDEX IF EXISTS public.idx_chats_comprador;
DROP INDEX IF EXISTS public.idx_chats_vendedor;
