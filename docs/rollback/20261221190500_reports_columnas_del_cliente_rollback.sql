-- Reversion de 20261221190500_reports_columnas_del_cliente.sql
--
-- Devuelve a anon y a authenticated el INSERT de tabla sobre reports, como
-- estaba antes, y quita la version del ledger para poder aplicarla de nuevo.
-- No toca filas, politicas, disparadores ni los demas permisos.
--
-- Solo tiene sentido si crear reportes falla con 42501 y no se ve por que. Si
-- lo que falta es una columna nueva, lo correcto es darle su permiso:
--   GRANT INSERT (columna) ON public.reports TO authenticated;
--
-- Se corre a mano como postgres, entera: el BEGIN y el COMMIT la hacen una sola
-- transaccion. Se puede correr dos veces.

BEGIN;

SET LOCAL lock_timeout = '5s';

-- Primero fuera los permisos por columna; si no, se quedarian junto al de tabla.
REVOKE INSERT ON public.reports FROM authenticated;
GRANT INSERT ON public.reports TO anon, authenticated;

DO $ledger$
BEGIN
  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    EXECUTE $q$DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261221190500'$q$;
  END IF;
END
$ledger$;

COMMIT;
