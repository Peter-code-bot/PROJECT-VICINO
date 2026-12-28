-- Reversión de 20261229001100_ocultar_cuenta_desde_la_restauracion.sql.
-- Vuelve a contar todos los reportes abiertos, también los que el equipo ya vio antes de restaurar. No toca filas. La web
-- funciona igual sin ella.
--
-- Se niega si ya no está el índice de 20261222170000: el de aquí sería entonces lo único que impide reportar dos veces lo
-- mismo. Antes hay que volver a poner aquel.
-- Se corre entera, a mano, como postgres. Se puede correr dos veces.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v record;
  v_md5 text;
BEGIN
  IF to_regclass('public.reports_reporter_target_child_safety_unique') IS NULL THEN
    RAISE EXCEPTION 'FRENO: falta reports_reporter_target_child_safety_unique. No se revierte nada.';
  END IF;
  FOR v IN
    SELECT * FROM (VALUES
      ('public.auto_hide_on_threshold()', '1ceeb4413f3e153afd1b4ac16b817944', '0345af4222e8aa0f183e010ead2de7d5'),
      ('vicino_guard.reporte_oculta_evento()', 'f27b872b866638962100ce30515a3953', 'cca8d8492d1fcf764322f0bcd69344a7'),
      ('vicino_guard.hilo_pasa_sus_reportes()', '1a1b4f3f90d11859b3ca809131a4774b', '94d6f660222c4d3499c74dfdffc9e141')
    ) AS t (firma, anterior, de_la_migracion)
  LOOP
    v_md5 := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure(v.firma));
    IF v_md5 IS DISTINCT FROM v.anterior AND v_md5 IS DISTINCT FROM v.de_la_migracion THEN
      RAISE EXCEPTION 'FRENO: % cambió después (md5 %). Revierte antes la que la cambió.', v.firma, coalesce(v_md5, 'no existe');
    END IF;
  END LOOP;
END
$freno$;

DO $recuento$
DECLARE
  v record;
BEGIN
  FOR v IN
    SELECT * FROM (VALUES
      ('public.auto_hide_on_threshold()',
       'AND status IN (''pending'', ''reviewed'') AND created_at > (SELECT vicino_guard.ultima_restauracion(NEW.target_type::text, NEW.target_id));',
       'AND status IN (''pending'', ''reviewed'');'),
      ('vicino_guard.reporte_oculta_evento()',
       'AND r.status IN (''pending''::public.report_status, ''reviewed''::public.report_status) AND r.created_at > (SELECT vicino_guard.ultima_restauracion(''community_event'', NEW.target_id));',
       'AND r.status IN (''pending''::public.report_status, ''reviewed''::public.report_status);'),
      ('vicino_guard.hilo_pasa_sus_reportes()',
       'AND r.status IN (''pending''::public.report_status, ''reviewed''::public.report_status) AND r.created_at > (SELECT vicino_guard.ultima_restauracion(''community_event'', v_evento))) >= 3;',
       'AND r.status IN (''pending''::public.report_status, ''reviewed''::public.report_status)) >= 3;')
    ) AS t (firma, desde_la_restauracion, todos)
  LOOP
    EXECUTE replace(pg_get_functiondef(v.firma::regprocedure), v.desde_la_restauracion, v.todos);
  END LOOP;
END
$recuento$;

DROP FUNCTION IF EXISTS vicino_guard.ultima_restauracion(text, uuid);
DROP INDEX IF EXISTS public.idx_audit_log_de_cada_cosa;
DROP INDEX IF EXISTS public.reports_reporter_target_abierto_unique;
DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261229001100';

COMMIT;
