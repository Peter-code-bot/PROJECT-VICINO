-- El precio de una publicación dice por qué se cobra: por hora, día, noche, mes, pieza o kilo.
--
--   products_services.unidad_precio
--       Opcional. Vacía, el precio se lee solo. La escribe quien publica, con los permisos de siempre.
--   unidades_de_precio(ids)
--       Las unidades de hasta mil publicaciones en una sola llamada: { id, unidad_precio }, solo de las que tienen.
--       Las listas salen de funciones con columnas fijas (inicio, cerca de ti, mapa, comunidades, citas); con esta,
--       la página lee al final las unidades de los ids que ya le llegaron, y ninguna de aquellas cambia.
--
-- Corre con los permisos de quien llama: enseña la unidad de las publicaciones que esa persona ya puede ver.
-- La unidad es solo texto junto al precio: no entra en el orden, los filtros ni el monto de una venta.
--
-- ORDEN CON LA WEB: primero esta migración y después la web que la usa. La web anterior no nombra la columna: publica y
-- edita igual, y no borra la que ya hubiera. La web nueva sin esta migración enseña los precios sin unidad y publica
-- sin ella, y se lo dice a quien eligió una.
-- Se puede repetir. Sin BEGIN/COMMIT: la transacción la pone quien la aplica.
-- Reversión: docs/rollback/20261228000200_unidad_del_precio_rollback.sql
-- Prueba: scripts/test-unidad-del-precio-sql.ts

SET LOCAL lock_timeout = '5s';

-- FRENO. Si la función no está, o es esta misma, sigue. Con otro cuerpo hay una versión posterior y no se pisa.
DO $freno$
DECLARE
  v_md5 text := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
                  WHERE p.oid = to_regprocedure('public.unidades_de_precio(uuid[])'));
BEGIN
  IF v_md5 <> '9102e7ccc2618008e9170fad35b89bfd' THEN
    RAISE EXCEPTION 'FRENO: unidades_de_precio ya existe con otro cuerpo (md5 %). No se aplica nada.', v_md5;
  END IF;
END
$freno$;

ALTER TABLE public.products_services ADD COLUMN IF NOT EXISTS unidad_precio text;

-- Las mismas que UNIDADES_PRECIO (packages/shared/src/validators/product.ts): si una cambia, cambian las dos.
DO $limite$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint c
                  WHERE c.conrelid = 'public.products_services'::regclass
                    AND c.conname = 'products_services_unidad_precio_check') THEN
    ALTER TABLE public.products_services ADD CONSTRAINT products_services_unidad_precio_check
      CHECK (unidad_precio IN ('hora', 'dia', 'noche', 'mes', 'pieza', 'kilo'));
  END IF;
END
$limite$;

COMMENT ON COLUMN public.products_services.unidad_precio IS
  'Por qué se cobra el precio (hora, dia, noche, mes, pieza o kilo). Vacía: el precio se lee solo.';

-- Los permisos de esta tabla son por columna: una columna nueva no hereda ninguno.
GRANT SELECT (unidad_precio), INSERT (unidad_precio), UPDATE (unidad_precio) ON public.products_services TO authenticated;
GRANT SELECT (unidad_precio) ON public.products_services TO anon;

CREATE OR REPLACE FUNCTION public.unidades_de_precio(p_ids uuid[])
RETURNS TABLE (id uuid, unidad_precio text)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $unidades$
  SELECT ps.id, ps.unidad_precio
    FROM public.products_services ps
   WHERE ps.id = ANY (p_ids[1:1000])
     AND ps.unidad_precio IS NOT NULL;
$unidades$;

COMMENT ON FUNCTION public.unidades_de_precio(uuid[]) IS
  'Por qué se cobra cada publicación de una página: solo las que tienen unidad y quien llama puede ver. Hasta mil ids.';

REVOKE ALL ON FUNCTION public.unidades_de_precio(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.unidades_de_precio(uuid[]) TO anon, authenticated, service_role;

DO $verifica$
DECLARE
  v_fn    CONSTANT regprocedure := 'public.unidades_de_precio(uuid[])'::regprocedure;
  v_tabla CONSTANT regclass     := 'public.products_services'::regclass;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a
                  WHERE a.attrelid = v_tabla AND a.attname = 'unidad_precio'
                    AND a.atttypid = 'text'::regtype AND NOT a.attnotnull AND NOT a.atthasdef)
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint c
                     WHERE c.conrelid = v_tabla AND c.conname = 'products_services_unidad_precio_check' AND c.convalidated
                       AND pg_get_constraintdef(c.oid) = 'CHECK ((unidad_precio = ANY (ARRAY[''hora''::text, ''dia''::text, '
                         || '''noche''::text, ''mes''::text, ''pieza''::text, ''kilo''::text])))') THEN
    RAISE EXCEPTION 'unidad_precio: la columna no quedó como debe';
  END IF;
  IF (SELECT p.prosecdef FROM pg_catalog.pg_proc p WHERE p.oid = v_fn)
     OR NOT has_function_privilege('anon', v_fn, 'EXECUTE')
     OR NOT has_function_privilege('authenticated', v_fn, 'EXECUTE')
     OR NOT has_column_privilege('anon', v_tabla, 'unidad_precio', 'SELECT')
     OR has_column_privilege('anon', v_tabla, 'unidad_precio', 'INSERT, UPDATE')
     OR NOT has_column_privilege('authenticated', v_tabla, 'unidad_precio', 'SELECT')
     OR NOT has_column_privilege('authenticated', v_tabla, 'unidad_precio', 'INSERT')
     OR NOT has_column_privilege('authenticated', v_tabla, 'unidad_precio', 'UPDATE') THEN
    RAISE EXCEPTION 'unidad_precio: permisos inesperados';
  END IF;
  -- La función enseña lo que deja ver la política de la tabla: sin ella lo enseñaría todo.
  IF NOT (SELECT c.relrowsecurity FROM pg_catalog.pg_class c WHERE c.oid = v_tabla) THEN
    RAISE EXCEPTION 'products_services: sin RLS';
  END IF;
END
$verifica$;

NOTIFY pgrst, 'reload schema';
