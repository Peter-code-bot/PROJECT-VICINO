-- Cuántas ofertas tiene una solicitud.
--
--   contar_ofertas(solicitud)
--       Un número. Es el que enseña la página de una solicitud a quien no la publicó. Una que no existe da cero. No
--       cuenta las de una cuenta que ya no se puede ver: tampoco salen en la lista de quien publicó.
--
-- Corre con los permisos de su dueño porque quien va a ofertar no es parte de lo que se cuenta. Solo contesta cuántas
-- son, nunca de quién ni de cuánto.
--
-- ORDEN CON LA WEB: primero esta migración y después la web que la usa. La web anterior no la nombra. La web nueva sin
-- esta migración no enseña el número.
-- Se puede repetir. Sin BEGIN/COMMIT: la transacción la pone quien la aplica.
-- Reversión: docs/rollback/20261229000700_contar_ofertas_rollback.sql
-- Prueba: scripts/test-ofertas-de-sus-dos-lados-sql.ts

SET LOCAL lock_timeout = '5s';

-- FRENO. Si la función no está, o es esta misma, sigue. Con otro cuerpo hay una versión posterior y no se pisa.
DO $freno$
DECLARE
  v_md5 text := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
                  WHERE p.oid = to_regprocedure('public.contar_ofertas(uuid)'));
BEGIN
  IF v_md5 <> 'd4d72eebd158d131fc2b6a10bf279c75' THEN
    RAISE EXCEPTION 'FRENO: contar_ofertas ya existe con otro cuerpo (md5 %). No se aplica nada.', v_md5;
  END IF;
END
$freno$;

CREATE OR REPLACE FUNCTION public.contar_ofertas(p_solicitud uuid)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $conteo$
  SELECT count(*)::integer
    FROM public.request_responses o
    JOIN public.profiles p ON p.id = o.seller_id
   WHERE o.request_id = p_solicitud AND NOT p.is_hidden;
$conteo$;

COMMENT ON FUNCTION public.contar_ofertas(uuid) IS
  'Cuántas ofertas tiene una solicitud. Solo el número, nunca de quién ni de cuánto.';

REVOKE ALL ON FUNCTION public.contar_ofertas(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.contar_ofertas(uuid) TO authenticated, service_role;

DO $verifica$
DECLARE
  v_fn CONSTANT regprocedure := 'public.contar_ofertas(uuid)'::regprocedure;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                  WHERE p.oid = v_fn AND p.prosecdef AND p.provolatile = 's' AND p.proconfig = ARRAY['search_path=""'])
     OR has_function_privilege('anon', v_fn, 'EXECUTE')
     OR NOT has_function_privilege('authenticated', v_fn, 'EXECUTE')
     OR public.contar_ofertas('00000000-0000-0000-0000-000000000000') <> 0 THEN
    RAISE EXCEPTION 'contar_ofertas: la función no quedó como debe';
  END IF;
END
$verifica$;

NOTIFY pgrst, 'reload schema';
