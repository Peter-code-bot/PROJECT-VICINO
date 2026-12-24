-- Ocultar solo: los reportes que el equipo ya vio dejan de contar.
--
-- Qué queda: a los 3 reportes abiertos algo se oculta solo, como hasta ahora, pero contando desde la última vez que el
-- equipo lo restauró. Los de antes siguen abiertos en su cola. Un evento y su hilo cuentan como uno.
--
-- Qué NO cambia: los de seguridad infantil, que ocultan con su propia regla; quién oculta, restaura o cierra; ni ninguna
-- fila.
--
-- También pone el índice de «un reporte abierto por persona, contenido y clase». Mientras siga el de 20261222170000,
-- que cuenta también los cerrados, no cambia nada.
--
-- ORDEN CON LA WEB: ninguno. La web no nombra nada de aquí y funciona igual con o sin ella.
-- Se puede repetir. Sin BEGIN/COMMIT: la transacción la pone quien la aplica.
-- Reversión: docs/rollback/20261229001100_ocultar_cuenta_desde_la_restauracion_rollback.sql
-- Prueba: scripts/test-reportes-otra-vez-sql.ts

SET LOCAL lock_timeout = '5s';

-- FRENO. Las tres funciones que cambian son las conocidas: la vigente o la que deja este archivo. Con otro cuerpo hay
-- una versión posterior y no se pisa.
DO $freno$
DECLARE
  v record;
  v_md5 text;
BEGIN
  FOR v IN
    SELECT * FROM (VALUES
      ('public.auto_hide_on_threshold()', '1ceeb4413f3e153afd1b4ac16b817944', '0345af4222e8aa0f183e010ead2de7d5'),
      ('vicino_guard.reporte_oculta_evento()', 'f27b872b866638962100ce30515a3953', 'cca8d8492d1fcf764322f0bcd69344a7'),
      ('vicino_guard.hilo_pasa_sus_reportes()', '1a1b4f3f90d11859b3ca809131a4774b', '94d6f660222c4d3499c74dfdffc9e141')
    ) AS t (firma, vigente, nueva)
  LOOP
    v_md5 := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure(v.firma));
    IF v_md5 IS DISTINCT FROM v.vigente AND v_md5 IS DISTINCT FROM v.nueva THEN
      RAISE EXCEPTION 'FRENO: % no es la conocida (md5 %). No se aplica nada.', v.firma, coalesce(v_md5, 'no existe');
    END IF;
  END LOOP;
END
$freno$;

CREATE OR REPLACE FUNCTION vicino_guard.ultima_restauracion(p_tipo text, p_id uuid)
RETURNS timestamptz
LANGUAGE sql
STABLE
SET search_path = ''
AS $restauracion$
  SELECT coalesce(max(a.created_at), '-infinity'::timestamptz)
    FROM public.audit_log a
   WHERE a.action IN ('unhide_listing', 'unhide_review', 'approve_review', 'unhide_community_post', 'unhide_community_event')
     AND (a.target_type, a.target_id) IN (
       SELECT p_tipo, p_id::text
       UNION ALL
       SELECT 'community_post', e.post_id::text
         FROM public.community_events e
        WHERE p_tipo = 'community_event' AND e.id = p_id AND e.post_id IS NOT NULL
       UNION ALL
       SELECT 'community_event', e.id::text
         FROM public.community_events e
        WHERE p_tipo = 'community_post' AND e.post_id = p_id
     );
$restauracion$;

COMMENT ON FUNCTION vicino_guard.ultima_restauracion(text, uuid) IS
  'Cuándo devolvió el equipo ese contenido a la vista por última vez, según audit_log; -infinity si nunca. p_tipo es el del enum reports. Las tres funciones que ocultan solas cuentan los reportes desde ahí. Ninguna sesión la puede ejecutar.';

REVOKE ALL ON FUNCTION vicino_guard.ultima_restauracion(text, uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE INDEX IF NOT EXISTS idx_audit_log_de_cada_cosa ON public.audit_log (target_id, target_type, created_at);

-- De cada una cambia solo la línea que cuenta. Repetirlo no hace nada: esa línea ya no está.
DO $recuento$
DECLARE
  v record;
BEGIN
  FOR v IN
    SELECT * FROM (VALUES
      ('public.auto_hide_on_threshold()',
       'AND status IN (''pending'', ''reviewed'');',
       'AND status IN (''pending'', ''reviewed'') AND created_at > (SELECT vicino_guard.ultima_restauracion(NEW.target_type::text, NEW.target_id));'),
      ('vicino_guard.reporte_oculta_evento()',
       'AND r.status IN (''pending''::public.report_status, ''reviewed''::public.report_status);',
       'AND r.status IN (''pending''::public.report_status, ''reviewed''::public.report_status) AND r.created_at > (SELECT vicino_guard.ultima_restauracion(''community_event'', NEW.target_id));'),
      ('vicino_guard.hilo_pasa_sus_reportes()',
       'AND r.status IN (''pending''::public.report_status, ''reviewed''::public.report_status)) >= 3;',
       'AND r.status IN (''pending''::public.report_status, ''reviewed''::public.report_status) AND r.created_at > (SELECT vicino_guard.ultima_restauracion(''community_event'', v_evento))) >= 3;')
    ) AS t (firma, todos, desde_la_restauracion)
  LOOP
    EXECUTE replace(pg_get_functiondef(v.firma::regprocedure), v.todos, v.desde_la_restauracion);
  END LOOP;
END
$recuento$;

CREATE UNIQUE INDEX IF NOT EXISTS reports_reporter_target_abierto_unique
  ON public.reports (reporter_id, target_type, target_id, (reason = 'child_safety'::public.report_reason))
  WHERE status IN ('pending'::public.report_status, 'reviewed'::public.report_status);

DO $verifica$
DECLARE
  v record;
  v_rol text;
BEGIN
  FOR v IN
    SELECT * FROM (VALUES
      ('public.auto_hide_on_threshold()', '1ceeb4413f3e153afd1b4ac16b817944', '0345af4222e8aa0f183e010ead2de7d5'),
      ('vicino_guard.reporte_oculta_evento()', 'f27b872b866638962100ce30515a3953', 'cca8d8492d1fcf764322f0bcd69344a7'),
      ('vicino_guard.hilo_pasa_sus_reportes()', '1a1b4f3f90d11859b3ca809131a4774b', '94d6f660222c4d3499c74dfdffc9e141')
    ) AS t (firma, vigente, nueva)
  LOOP
    IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p WHERE p.oid = v.firma::regprocedure)
       IS DISTINCT FROM v.nueva THEN
      RAISE EXCEPTION '% no quedó como debe', v.firma;
    END IF;
  END LOOP;
  FOREACH v_rol IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF has_function_privilege(v_rol, 'vicino_guard.ultima_restauracion(text,uuid)', 'EXECUTE') THEN
      RAISE EXCEPTION '% puede ejecutar vicino_guard.ultima_restauracion', v_rol;
    END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_index i
                  WHERE i.indexrelid = to_regclass('public.reports_reporter_target_abierto_unique')
                    AND i.indrelid = 'public.reports'::regclass AND i.indisunique AND i.indisvalid AND i.indpred IS NOT NULL) THEN
    RAISE EXCEPTION 'el índice de un reporte abierto por persona no quedó como debe';
  END IF;
END
$verifica$;
