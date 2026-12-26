-- Qué era lo guardado que ya no se puede ver.
--
-- block_aware_products_select solo enseña las publicaciones disponibles. En cuanto quien vende pausa una, se le agota o
-- la elimina, quien la guardó deja de leerla y su tarjeta no puede decir cuál era.
--
--   titulos_de_mis_guardados()
--       De lo que guardó quien pregunta y ya no puede leer: el id, el título y por qué ('pausado', 'agotado' o
--       'eliminado'). Nada más: ni foto, ni precio, ni de quién es.
--
--   "Se guarda lo que se ve"
--       Una publicación se guarda solo si en ese momento se puede leer: la función cuenta qué era lo que cada quien ya
--       había visto, y nada más. Es una política RESTRICTIVA: se suma a la que ya hay, que no cambia. Lo guardado se
--       queda, y quitarlo sigue igual.
--
-- Nada de un borrador, de lo que ocultó moderación, de una cuenta suspendida, ni entre dos personas con un bloqueo en
-- cualquier sentido. Lo de una cuenta cerrada se borra con ella, y lo guardado también. Las tablas no se abren: sus
-- reglas de lectura no cambian.
--
-- ORDEN CON LA WEB: da igual. Sin la función, la web nueva dice lo mismo que hoy, y la anterior no la nombra. A quien
-- quiere guardar algo que acaban de pausar, la nueva le dice que ya no está disponible; la anterior, que no se pudo.
-- Se puede repetir. Sin BEGIN/COMMIT: la transacción la pone quien la aplica.
-- Reversión: docs/rollback/20261229001600_que_era_lo_guardado_rollback.sql
-- Prueba: scripts/test-que-era-lo-guardado-sql.ts

SET LOCAL lock_timeout = '5s';

-- FRENO. Si la función no está, o es esta misma, sigue. Con otro cuerpo hay una versión posterior y no se pisa.
DO $freno$
DECLARE
  v_md5 text := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
                  WHERE p.oid = to_regprocedure('public.titulos_de_mis_guardados()'));
BEGIN
  IF v_md5 <> '26eca60fdec56cff93cd7c03a9c39364' THEN
    RAISE EXCEPTION 'FRENO: titulos_de_mis_guardados ya existe con otro cuerpo (md5 %). No se aplica nada.', v_md5;
  END IF;
END
$freno$;

DO $crea$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
     WHERE schemaname = 'public' AND tablename = 'favorites'
       AND policyname = 'Se guarda lo que se ve'
  ) THEN
    CREATE POLICY "Se guarda lo que se ve" ON public.favorites
      AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (false);
  END IF;
END
$crea$;

-- Qué puede leer cada quien ya lo dicen las reglas de las publicaciones, y aquí se aplican las de quien guarda.
ALTER POLICY "Se guarda lo que se ve" ON public.favorites
  TO authenticated
  WITH CHECK (EXISTS (SELECT 1 FROM public.products_services p WHERE p.id = favorites.producto_id));

-- SECURITY DEFINER porque quien guardó ya no puede leer la publicación. El candado es lo guardado: solo cuenta lo de
-- quien llama. Lo que esa persona publicó no sale, porque eso sí lo puede leer.
CREATE OR REPLACE FUNCTION public.titulos_de_mis_guardados()
RETURNS TABLE(id uuid, titulo text, motivo text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $guardados$
  SELECT p.id, p.titulo, p.estatus::text
    FROM public.favorites f
    JOIN public.products_services p ON p.id = f.producto_id
    JOIN public.profiles v ON v.id = p.creador_id
   WHERE f.usuario_id = (SELECT auth.uid())
     AND p.creador_id <> (SELECT auth.uid())
     AND p.estatus IN ('pausado', 'agotado', 'eliminado')
     AND NOT p.is_hidden
     AND NOT v.is_hidden
     AND NOT (p.creador_id = ANY ((SELECT vicino_guard.bloqueados_conmigo())::uuid[]));
$guardados$;

COMMENT ON FUNCTION public.titulos_de_mis_guardados() IS
  'De lo que guardó quien llama y ya no puede leer: id, título y si está en pausa, agotado o eliminado. Nada de borradores, de lo oculto por moderación, de cuentas suspendidas ni entre bloqueados.';

REVOKE ALL ON FUNCTION public.titulos_de_mis_guardados() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.titulos_de_mis_guardados() TO authenticated, service_role;

DO $verifica$
DECLARE
  v_fn CONSTANT regprocedure := 'public.titulos_de_mis_guardados()'::regprocedure;
BEGIN
  -- Su dueño tiene que leer las tablas sin sus reglas. Con otro, la función vería lo mismo que quien pregunta: nada.
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_roles r ON r.oid = p.proowner
                  WHERE p.oid = v_fn AND p.prosecdef AND p.provolatile = 's' AND p.proconfig = ARRAY['search_path=""']
                    AND (r.rolsuper OR r.rolbypassrls OR NOT EXISTS (
                      SELECT 1 FROM pg_catalog.pg_class c
                       WHERE c.relowner <> r.oid AND c.oid IN ('public.favorites'::regclass,
                             'public.products_services'::regclass, 'public.profiles'::regclass))))
     OR has_function_privilege('anon', v_fn, 'EXECUTE')
     OR NOT has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
    RAISE EXCEPTION 'titulos_de_mis_guardados: la función no quedó como debe';
  END IF;
  -- Con ese nombre, una regla que no fuera restrictiva dejaría guardar más, no menos.
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
     WHERE schemaname = 'public' AND tablename = 'favorites'
       AND policyname = 'Se guarda lo que se ve'
       AND permissive = 'RESTRICTIVE' AND cmd = 'INSERT'
  ) THEN
    RAISE EXCEPTION 'favorites: ya hay otra regla con el nombre "Se guarda lo que se ve". No se aplica nada.';
  END IF;
  -- Sin sesión no hay nada guardado. De paso comprueba que la consulta corre con las tablas de esta base.
  PERFORM 1 FROM public.titulos_de_mis_guardados();
END
$verifica$;

NOTIFY pgrst, 'reload schema';
