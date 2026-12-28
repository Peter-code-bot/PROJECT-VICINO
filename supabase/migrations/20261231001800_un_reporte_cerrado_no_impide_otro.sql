-- 20261231001800: quien ya reporto algo puede volver a reportarlo cuando el equipo cerro su primer reporte.
--
-- Quedaban dos indices unicos. El nuevo (reports_reporter_target_abierto_unique, de 20261229001100) solo cuenta los reportes
-- abiertos. El viejo (reports_reporter_target_child_safety_unique, de 20261222170000) cuenta todos, tambien los cerrados, y por eso
-- el segundo reporte se rechazaba para siempre. No toca ninguna fila.
--
-- ORDEN CON LA WEB: da igual. La web no nombra indices, y el aviso de «ya lo reportaste» sale del nuevo.
--
-- FRENO. Si el nuevo no esta, completo y solo para los abiertos, no se quita el viejo.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261231001800_un_reporte_cerrado_no_impide_otro_rollback.sql. Va antes que la de 20261229001100.
-- Prueba: scripts/test-reportes-otra-vez-sql.ts

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';

DO $guarda$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_index i
     WHERE i.indexrelid = to_regclass('public.reports_reporter_target_abierto_unique')
       AND i.indrelid = 'public.reports'::regclass
       AND i.indisunique AND i.indisvalid AND i.indpred IS NOT NULL) THEN
    RAISE EXCEPTION 'falta el indice de un reporte abierto por persona: no se quita el viejo';
  END IF;
END
$guarda$;

DROP INDEX IF EXISTS public.reports_reporter_target_child_safety_unique;

DO $verifica$
BEGIN
  IF to_regclass('public.reports_reporter_target_child_safety_unique') IS NOT NULL THEN
    RAISE EXCEPTION 'el indice viejo sigue ahi';
  END IF;
END
$verifica$;
