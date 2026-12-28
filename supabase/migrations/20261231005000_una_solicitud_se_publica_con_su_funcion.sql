-- Una solicitud se publica con create_purchase_request_v2, y con nada mas.
--
--   permiso      quien usa la app no agrega filas a la tabla: lo hace la funcion, que corre con los permisos de su dueno.
--   regla        purchase_requests_insert se queda, sin dejar pasar a nadie.
--
-- Leerlas y cerrarlas sigue igual, y ni la funcion ni service_role pasan por aqui.
--
-- ORDEN CON LA WEB: ninguno. createPurchaseRequest ya publica con la funcion.
--
-- FRENO. purchase_requests_insert tiene que ser la unica regla para agregar filas, y la funcion tiene que correr con los permisos
-- de su dueno: si no, nadie podria publicar.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261231005000_una_solicitud_se_publica_con_su_funcion_rollback.sql
-- Prueba: scripts/test-publicar-solicitud-sql.ts

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v_funcion regprocedure := 'vicino_guard.create_purchase_request_v2(uuid,text,float8,float8,text[],text,numeric,text,integer)'::regprocedure;
BEGIN
  IF (SELECT array_agg(p.policyname::text) FROM pg_catalog.pg_policies p
       WHERE p.schemaname = 'public' AND p.tablename = 'purchase_requests' AND p.permissive = 'PERMISSIVE' AND p.cmd IN ('INSERT', 'ALL'))
     IS DISTINCT FROM ARRAY['purchase_requests_insert']
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policies p
                     WHERE p.schemaname = 'public' AND p.tablename = 'purchase_requests' AND p.policyname = 'purchase_requests_insert'
                       AND (p.with_check = 'false' OR (p.with_check LIKE '%buyer_id%' AND p.with_check LIKE '%cuenta_suspendida%'))) THEN
    RAISE EXCEPTION 'solicitudes: las reglas para agregar no son las revisadas. No se aplica nada.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                  WHERE p.oid = v_funcion AND p.prosecdef
                    AND has_table_privilege(p.proowner, 'public.purchase_requests'::regclass, 'INSERT'))
     OR NOT has_function_privilege('authenticated', v_funcion, 'EXECUTE') THEN
    RAISE EXCEPTION 'solicitudes: la funcion que las publica no es la revisada. No se aplica nada.';
  END IF;
END
$freno$;

ALTER POLICY purchase_requests_insert ON public.purchase_requests WITH CHECK (false);

-- Quitar el permiso de la tabla quita tambien los de sus columnas.
REVOKE INSERT ON public.purchase_requests FROM PUBLIC, anon, authenticated;

DO $despues$
BEGIN
  IF has_any_column_privilege('authenticated', 'public.purchase_requests', 'INSERT')
     OR has_any_column_privilege('anon', 'public.purchase_requests', 'INSERT')
     OR NOT has_table_privilege('service_role', 'public.purchase_requests', 'INSERT')
     OR NOT has_column_privilege('authenticated', 'public.purchase_requests', 'title', 'SELECT')
     OR NOT (SELECT c.relrowsecurity FROM pg_catalog.pg_class c WHERE c.oid = 'public.purchase_requests'::regclass) THEN
    RAISE EXCEPTION 'solicitudes: los permisos no quedaron como deben. No se aplica nada.';
  END IF;
END
$despues$;
