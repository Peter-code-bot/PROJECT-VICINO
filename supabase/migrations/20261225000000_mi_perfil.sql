-- public.mi_perfil(): la persona lee su propio perfil con una función.
--
-- Devuelve una fila, la de quien llama, con lo que piden el armazón de la app, el alta, el alta de vendedor, los
-- avisos y el proxy. Cada sitio escoge sus columnas: supabase.rpc('mi_perfil').select('nombre, foto').
--
-- Todo sale de una sola lectura. El alta lo necesita: compara onboarding_revision con los datos que llegaron con
-- ella, y en dos consultas podrían venir de momentos distintos.
--
-- Sin sesión no se puede llamar. No devuelve correo, teléfono, RFC, coordenadas ni el token de avisos.
--
-- SE APLICA ANTES DE PUBLICAR LA WEB QUE LA LLAMA. No quita ni cambia nada: la web de hoy sigue igual.
-- Sin BEGIN/COMMIT: la transacción la pone quien la aplica.
-- Reversión: docs/rollback/20261225000000_mi_perfil_rollback.sql. Prueba: scripts/test-mi-perfil-sql.ts.

SET LOCAL lock_timeout = '5s';

CREATE FUNCTION public.mi_perfil()
RETURNS TABLE (
  id uuid, username text, nombre text, bio text, foto text,
  es_vendedor boolean, seller_type text, categoria_negocio text, nombre_negocio text,
  descripcion_negocio text, metodos_pago_aceptados text,
  intereses text[], notification_preferences jsonb, alta_vendedor_paso text,
  has_seen_onboarding boolean, onboarding_camino text, onboarding_paso text, onboarding_revision integer
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $mi_perfil$
  SELECT p.id, p.username, p.nombre, p.bio, p.foto,
         p.es_vendedor, p.seller_type, p.categoria_negocio, p.nombre_negocio,
         p.descripcion_negocio, p.metodos_pago_aceptados,
         p.intereses, p.notification_preferences, p.alta_vendedor_paso,
         p.has_seen_onboarding, p.onboarding_camino, p.onboarding_paso, p.onboarding_revision
    FROM public.profiles p
   WHERE p.id = (SELECT auth.uid());
$mi_perfil$;

REVOKE ALL ON FUNCTION public.mi_perfil() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mi_perfil() TO authenticated;

DO $verifica$
DECLARE
  c_f CONSTANT text := 'public.mi_perfil()';
BEGIN
  IF has_function_privilege('anon', c_f, 'EXECUTE') OR NOT has_function_privilege('authenticated', c_f, 'EXECUTE') THEN
    RAISE EXCEPTION 'mi_perfil: permisos inesperados';
  END IF;
  IF (SELECT NOT p.prosecdef OR p.proconfig IS NULL OR NOT ('search_path=""' = ANY (p.proconfig))
        FROM pg_catalog.pg_proc p WHERE p.oid = c_f::regprocedure) THEN
    RAISE EXCEPTION 'mi_perfil: sin SECURITY DEFINER o sin search_path vacio';
  END IF;
END
$verifica$;

NOTIFY pgrst, 'reload schema';
