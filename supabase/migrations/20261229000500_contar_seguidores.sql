-- Cuántas personas siguen a una cuenta y a cuántas sigue ella, en una sola llamada.
--
--   contar_seguidores(cuenta)
--       Siempre un renglón: { seguidores, siguiendo }. Son los dos números que enseña la página de una tienda, que antes
--       los pedía en dos consultas. Una cuenta que no existe da cero y cero.
--
-- Corre con los permisos de su dueño porque quien visita una tienda no es parte de lo que se cuenta. Solo contesta
-- cuántos son, nunca quiénes.
--
-- ORDEN CON LA WEB: primero esta migración y después la web que la usa. La web anterior no la nombra. La web nueva sin
-- esta migración enseña «—» en los dos números.
-- Se puede repetir. Sin BEGIN/COMMIT: la transacción la pone quien la aplica.
-- Reversión: docs/rollback/20261229000500_contar_seguidores_rollback.sql
-- Prueba: scripts/test-contar-seguidores-sql.ts

SET LOCAL lock_timeout = '5s';

-- FRENO. Si la función no está, o es esta misma, sigue. Con otro cuerpo hay una versión posterior y no se pisa.
DO $freno$
DECLARE
  v_md5 text := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
                  WHERE p.oid = to_regprocedure('public.contar_seguidores(uuid)'));
BEGIN
  IF v_md5 <> '2c3b90c49dc098ffb5512b59678f1c11' THEN
    RAISE EXCEPTION 'FRENO: contar_seguidores ya existe con otro cuerpo (md5 %). No se aplica nada.', v_md5;
  END IF;
END
$freno$;

CREATE OR REPLACE FUNCTION public.contar_seguidores(p_cuenta uuid)
RETURNS TABLE (seguidores integer, siguiendo integer)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $conteo$
  SELECT (SELECT count(*)::integer FROM public.store_follows s WHERE s.store_id = p_cuenta),
         (SELECT count(*)::integer FROM public.store_follows s WHERE s.follower_id = p_cuenta);
$conteo$;

COMMENT ON FUNCTION public.contar_seguidores(uuid) IS
  'Cuántas personas siguen a una cuenta y a cuántas sigue ella. Solo los números, nunca quiénes.';

REVOKE ALL ON FUNCTION public.contar_seguidores(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.contar_seguidores(uuid) TO anon, authenticated, service_role;

DO $verifica$
DECLARE
  v_fn CONSTANT regprocedure := 'public.contar_seguidores(uuid)'::regprocedure;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                  WHERE p.oid = v_fn AND p.prosecdef AND p.provolatile = 's' AND p.proconfig = ARRAY['search_path=""'])
     OR NOT has_function_privilege('anon', v_fn, 'EXECUTE')
     OR NOT has_function_privilege('authenticated', v_fn, 'EXECUTE')
     OR (SELECT count(*) FROM public.contar_seguidores('00000000-0000-0000-0000-000000000000')) <> 1 THEN
    RAISE EXCEPTION 'contar_seguidores: la función no quedó como debe';
  END IF;
END
$verifica$;

NOTIFY pgrst, 'reload schema';
