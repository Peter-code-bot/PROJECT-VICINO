-- reports: el cliente inserta solo las columnas que manda /api/reports.
--
-- Un reporte se crea en un unico sitio: POST /api/reports
-- (apps/web/app/api/reports/route.ts), con la sesion de la persona. La ruta
-- manda cinco columnas: reporter_id, target_type, target_id, reason y
-- description. Las demas las pone la base con sus valores por defecto, y la
-- revision la escriben las RPC de moderacion.
--
-- Esta migracion deja el permiso igual que ese contrato: INSERT columna por
-- columna para authenticated, como products_services y messages
-- (20261206200000), y ninguno para anon, porque reportar pide sesion.
--
-- Nadie mas inserta en reports con la sesion de una persona: revisado el
-- 21-dic-2026 en apps/, packages/, scripts/ y supabase/functions. El panel lee
-- la tabla y la escribe por RPC; los disparadores y esas RPC son SECURITY
-- DEFINER y no usan los permisos de authenticated.
--
-- Que NO cambia: los demas permisos de reports, sus politicas y disparadores,
-- service_role ni ninguna fila. La ruta sigue leyendo el id de lo que crea.
--
-- OBLIGACION. Toda columna nueva de reports que escriba el cliente necesita,
-- en la misma migracion que la crea:
--   GRANT INSERT (columna) ON public.reports TO authenticated;
-- ADD COLUMN no hereda los permisos de sus hermanas, y sin ese GRANT la ruta
-- responde 42501 a todo el mundo. Y un REVOKE INSERT de tabla quita tambien los
-- permisos por columna: hay que volver a darlos. Lo vigila
-- scripts/test-reports-columnas-del-cliente-sql.ts, que compara este permiso
-- con las columnas que manda la ruta.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica.
-- Reversion: docs/rollback/20261221190500_reports_columnas_del_cliente_rollback.sql
-- Idempotente.

SET LOCAL lock_timeout = '5s';

REVOKE INSERT ON public.reports FROM PUBLIC, anon, authenticated;

GRANT INSERT (reporter_id, target_type, target_id, reason, description)
  ON public.reports TO authenticated;

-- Comprobar que sirvio. Si algo no cuajo, revienta y se deshace todo.
DO $verify$
DECLARE
  -- En orden alfabetico, como las devuelve la consulta de abajo.
  v_del_cliente constant text[] :=
    ARRAY['description', 'reason', 'reporter_id', 'target_id', 'target_type'];
  v_puede text[];
  v_sin_valor text;
BEGIN
  -- has_column_privilege ve el permiso efectivo: de tabla, de columna, de
  -- PUBLIC, heredado de otro rol o dado por alguien que no es el dueno.
  SELECT coalesce(array_agg(a.attname::text ORDER BY a.attname::text COLLATE "C"), '{}')
    INTO v_puede
    FROM pg_attribute a
   WHERE a.attrelid = 'public.reports'::regclass
     AND a.attnum > 0
     AND NOT a.attisdropped
     AND has_column_privilege('authenticated', a.attrelid, a.attnum, 'INSERT');
  IF v_puede IS DISTINCT FROM v_del_cliente THEN
    RAISE EXCEPTION 'authenticated tenia que quedar con INSERT en % de reports y quedo con %',
      v_del_cliente, v_puede;
  END IF;

  IF has_any_column_privilege('anon', 'public.reports', 'INSERT') THEN
    RAISE EXCEPTION 'anon conserva INSERT en reports';
  END IF;

  -- Con solo esas columnas el reporte tiene que entrar: lo demas que sea
  -- obligatorio necesita un valor por defecto.
  SELECT string_agg(a.attname::text, ', ' ORDER BY a.attnum)
    INTO v_sin_valor
    FROM pg_attribute a
   WHERE a.attrelid = 'public.reports'::regclass
     AND a.attnum > 0
     AND NOT a.attisdropped
     AND a.attnotnull
     AND NOT a.atthasdef
     AND a.attidentity = ''
     AND a.attname::text <> ALL (v_del_cliente);
  IF v_sin_valor IS NOT NULL THEN
    RAISE EXCEPTION 'reports pide un valor que el cliente no puede mandar: %', v_sin_valor;
  END IF;

  -- Lo que no se debia tocar.
  IF NOT has_column_privilege('authenticated', 'public.reports', 'id', 'SELECT') THEN
    RAISE EXCEPTION 'authenticated no puede leer el id de reports: la ruta no podria responder';
  END IF;
  IF NOT has_table_privilege('service_role', 'public.reports', 'INSERT') THEN
    RAISE EXCEPTION 'service_role perdio el INSERT de reports';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.reports'::regclass) THEN
    RAISE EXCEPTION 'reports esta sin RLS';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies
                  WHERE schemaname = 'public' AND tablename = 'reports'
                    AND policyname = 'users_can_create_reports' AND cmd = 'INSERT') THEN
    RAISE EXCEPTION 'falta la politica users_can_create_reports: nadie podria reportar';
  END IF;
END
$verify$;
