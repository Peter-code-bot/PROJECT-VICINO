-- Un enlace de invitación dice si pide aprobación.
--
--   invitacion_pide_aprobacion(token)
--       true   La comunidad es privada y el enlace no da entrada directa: al tocar se manda una solicitud.
--       false  Se entra directo.
--       null   El enlace no existe o ya no está vigente: no se dice nada de la comunidad.
--
-- Es la regla de canjear_invitacion_comunidad, para que la página lo diga antes del toque. Si el enlace está
-- vigente lo decide vista_invitacion_comunidad: hay una sola regla.
--
-- Como la vista, solo la ejecuta service_role: la página la pide desde el servidor, con el token del enlace. Corre con
-- los permisos de quien llama, y a la tabla de enlaces solo llega service_role. Va aparte y no como otra columna de
-- la vista porque agregarle una obligaría a quitarla primero.
--
-- ORDEN CON LA WEB: ninguno. Sin esta función, la página se ve como hasta ahora.
-- Se puede repetir. Sin BEGIN/COMMIT: la transacción la pone quien la aplica.
-- Reversión: docs/rollback/20261227000400_comunidades_invitacion_pide_aprobacion_rollback.sql
-- Prueba: scripts/test-comunidades-invitacion-pide-aprobacion-sql.ts

SET LOCAL lock_timeout = '5s';

-- FRENO. Si la función no está, o es esta misma, sigue. Con otro cuerpo hay una versión posterior y no se pisa.
DO $freno$
DECLARE
  v_md5 text := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
                  WHERE p.oid = to_regprocedure('public.invitacion_pide_aprobacion(text)'));
BEGIN
  IF v_md5 <> '44305389286262ba0a54dc818b35ef75' THEN
    RAISE EXCEPTION 'FRENO: invitacion_pide_aprobacion ya existe con otro cuerpo (md5 %). No se aplica nada.', v_md5;
  END IF;
END
$freno$;

CREATE OR REPLACE FUNCTION public.invitacion_pide_aprobacion(p_token text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $pide$
  SELECT c.es_privada AND NOT i.entra_directo
    FROM public.vista_invitacion_comunidad(p_token) v
    JOIN public.community_invites i ON i.token = p_token
    JOIN public.communities c ON c.id = i.community_id
   WHERE v.estado = 'vigente';
$pide$;

COMMENT ON FUNCTION public.invitacion_pide_aprobacion(text) IS
  'Si un enlace de invitación vigente manda una solicitud en vez de dar la entrada. NULL si no existe o no está vigente. Solo service_role.';

REVOKE ALL ON FUNCTION public.invitacion_pide_aprobacion(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.invitacion_pide_aprobacion(text) TO service_role;

DO $verifica$
DECLARE
  v_fn CONSTANT regprocedure := 'public.invitacion_pide_aprobacion(text)'::regprocedure;
BEGIN
  IF (SELECT p.prosecdef FROM pg_catalog.pg_proc p WHERE p.oid = v_fn)
     OR NOT has_function_privilege('service_role', v_fn, 'EXECUTE')
     OR has_function_privilege('anon', v_fn, 'EXECUTE')
     OR has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
    RAISE EXCEPTION 'invitacion_pide_aprobacion: permisos inesperados';
  END IF;
  -- Con los permisos de quien llama: si service_role no lee estas tablas, la función no serviría.
  IF NOT has_table_privilege('service_role', 'public.community_invites', 'SELECT')
     OR NOT has_table_privilege('service_role', 'public.communities', 'SELECT')
     OR NOT has_function_privilege('service_role', 'public.vista_invitacion_comunidad(text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'service_role no puede leer los enlaces de invitación';
  END IF;
END
$verifica$;

NOTIFY pgrst, 'reload schema';
