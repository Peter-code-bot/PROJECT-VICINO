-- Reversion de 20261214130000_contadores_no_mueven_updated_at. Se corre a mano
-- en el SQL Editor, como postgres.
--
-- Devuelve products_updated_at a como lo dejo 20260320000004: sin condicion,
-- cada UPDATE de la fila (tambien una vista, una venta o un favorito) vuelve a
-- mover updated_at. public.handle_updated_at() no cambia en ningun sentido.
-- Borra tambien la fila del ledger; si la migracion se aplico sin el ledger
-- (pegada en el SQL Editor), el DELETE no encuentra nada y no pasa nada.
-- Prueba: scripts/test-contadores-updated-at-sql.ts.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE TRIGGER products_updated_at
  BEFORE UPDATE ON public.products_services
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

DELETE FROM supabase_migrations.schema_migrations
WHERE version = '20261214130000' AND name = 'contadores_no_mueven_updated_at';

-- Autocomprobacion: un solo trigger, BEFORE UPDATE por fila, sin condicion y
-- sobre la funcion de siempre. Si no, la transaccion se deshace.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger t
    WHERE t.tgrelid = 'public.products_services'::regclass
      AND t.tgname = 'products_updated_at'
      AND NOT t.tgisinternal
      AND t.tgenabled = 'O'
      AND t.tgtype = 19
      AND t.tgqual IS NULL
      AND t.tgfoid = 'public.handle_updated_at()'::regprocedure
  ) THEN
    RAISE EXCEPTION 'products_updated_at no quedo como en 20260320000004';
  END IF;
END
$$;

COMMIT;
