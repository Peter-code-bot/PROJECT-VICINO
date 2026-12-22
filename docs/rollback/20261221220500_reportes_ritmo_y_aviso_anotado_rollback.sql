-- Reversion de 20261221220500_reportes_ritmo_y_aviso_anotado.sql
--
-- Quita los dos disparadores y sus funciones, y borra la version del ledger para
-- poder aplicarla de nuevo. No toca filas. El tope por hora de /api/reports
-- sigue en la app.
--
-- Si la app publicada ya no anota el aviso a la autoridad por su cuenta, volver
-- atras deja esos avisos sin fila en la bitacora: revierte tambien la app.
--
-- Se corre a mano como postgres, entera: el BEGIN y el COMMIT la hacen una sola
-- transaccion. Se puede correr dos veces.

BEGIN;

SET LOCAL lock_timeout = '5s';

DROP TRIGGER IF EXISTS trg_reports_ritmo ON public.reports;
DROP TRIGGER IF EXISTS trg_critical_reports_anota_aviso ON public.critical_reports;
DROP FUNCTION IF EXISTS vicino_guard.reporte_con_ritmo();
DROP FUNCTION IF EXISTS vicino_guard.aviso_a_autoridad_se_anota();

DELETE FROM supabase_migrations.schema_migrations
 WHERE version = '20261221220500';

COMMIT;
