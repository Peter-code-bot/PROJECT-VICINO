-- Revierte 20261231001800_un_reporte_cerrado_no_impide_otro.sql: vuelve a poner el indice viejo. Se puede repetir.
-- Si alguien ya reporto dos veces lo mismo, que es lo que el cambio permite, el indice no se puede crear: se dice antes y no cambia nada.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';

DO $guarda$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.reports
     WHERE reporter_id IS NOT NULL
     GROUP BY reporter_id, target_type, target_id, (reason = 'child_safety'::public.report_reason)
    HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'ya hay reportes repetidos: el indice viejo no se puede volver a poner';
  END IF;
END
$guarda$;

CREATE UNIQUE INDEX IF NOT EXISTS reports_reporter_target_child_safety_unique
  ON public.reports (reporter_id, target_type, target_id, (reason = 'child_safety'::public.report_reason));

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231001800';

COMMIT;
