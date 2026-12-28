-- Las categorias de una solicitud se guardan con create_purchase_request_v2, y con nada mas.
--
-- La misma regla que tienen las solicitudes desde 20261231005000:
--
--   permiso      quien usa la app no agrega filas a la tabla: lo hace la funcion, que corre con los permisos de su dueno.
--   regla        prc_insert se queda, sin dejar pasar a nadie.
--
-- Leerlas sigue igual, y ni la funcion ni service_role pasan por aqui.
--
-- ORDEN CON LA WEB: ninguno. createPurchaseRequest ya publica con la funcion, y nada mas agrega categorias a una solicitud.
--
-- FRENO. prc_insert tiene que ser la unica regla para agregar filas, y la funcion tiene que correr con los permisos de su dueno: si
-- no, nadie podria publicar.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261231007100_categorias_de_una_solicitud_con_su_funcion_rollback.sql
-- Prueba: scripts/test-categorias-de-solicitud-sql.ts

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v_funcion regprocedure := 'vicino_guard.create_purchase_request_v2(uuid,text,float8,float8,text[],text,numeric,text,integer)'::regprocedure;
BEGIN
  IF (SELECT array_agg(p.policyname::text) FROM pg_catalog.pg_policies p
       WHERE p.schemaname = 'public' AND p.tablename = 'purchase_request_categories' AND p.permissive = 'PERMISSIVE' AND p.cmd IN ('INSERT', 'ALL'))
     IS DISTINCT FROM ARRAY['prc_insert']
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policies p
                     WHERE p.schemaname = 'public' AND p.tablename = 'purchase_request_categories' AND p.policyname = 'prc_insert'
                       AND (p.with_check = 'false' OR (p.with_check LIKE '%request_id%' AND p.with_check LIKE '%buyer_id%'))) THEN
    RAISE EXCEPTION 'categorias: las reglas para agregar no son las revisadas. No se aplica nada.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                  WHERE p.oid = v_funcion AND p.prosecdef
                    AND has_table_privilege(p.proowner, 'public.purchase_request_categories'::regclass, 'INSERT'))
     OR NOT has_function_privilege('authenticated', v_funcion, 'EXECUTE') THEN
    RAISE EXCEPTION 'categorias: la funcion que las guarda no es la revisada. No se aplica nada.';
  END IF;
END
$freno$;

ALTER POLICY prc_insert ON public.purchase_request_categories WITH CHECK (false);

-- Quitar el permiso de la tabla quita tambien los de sus columnas.
REVOKE INSERT ON public.purchase_request_categories FROM PUBLIC, anon, authenticated;

DO $despues$
BEGIN
  IF has_any_column_privilege('authenticated', 'public.purchase_request_categories', 'INSERT')
     OR has_any_column_privilege('anon', 'public.purchase_request_categories', 'INSERT')
     OR NOT has_table_privilege('service_role', 'public.purchase_request_categories', 'INSERT')
     OR NOT has_table_privilege('authenticated', 'public.purchase_request_categories', 'SELECT')
     OR NOT (SELECT c.relrowsecurity FROM pg_catalog.pg_class c WHERE c.oid = 'public.purchase_request_categories'::regclass) THEN
    RAISE EXCEPTION 'categorias: los permisos no quedaron como deben. No se aplica nada.';
  END IF;
END
$despues$;
