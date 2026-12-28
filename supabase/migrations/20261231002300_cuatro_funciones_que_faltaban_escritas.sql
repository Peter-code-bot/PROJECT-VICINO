-- Cuatro funciones que la base ya tenia y ninguna migracion escribia. Con esto, el repo solo vuelve a levantarla.
--
--   increment_product_view(p_id)   suma una vista a una publicacion disponible y visible. La llama la ficha, tambien sin sesion.
--   get_my_profile()               el perfil de quien llama.
--   admin_list_users()             los perfiles, para quien administra.
--   admin_get_user(p_user_id)      un perfil, para quien administra.
--
-- Estan copiadas de produccion el 28-dic-2026, con su texto y sus permisos. Donde ya existen no se vuelven a escribir ni se les
-- cambia un permiso: se comprueba que sean las mismas. Donde faltan, se crean.
--
-- ORDEN CON LA WEB: ninguno.
--
-- FRENO. Si una existe con otro texto o con otros permisos, no se aplica nada: hay que mirar cual vale antes de escribirla.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261231002300_cuatro_funciones_que_faltaban_escritas_rollback.sql
-- Prueba: scripts/test-funciones-que-faltaban-escritas-sql.ts

SET LOCAL lock_timeout = '5s';

DO $faltan$
BEGIN
  IF to_regprocedure('public.increment_product_view(uuid)') IS NULL THEN
CREATE FUNCTION public.increment_product_view(p_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  UPDATE public.products_services SET vistas_count = vistas_count + 1
  WHERE id = p_id AND estatus = 'disponible' AND is_hidden = false;
END; $function$;
    REVOKE ALL ON FUNCTION public.increment_product_view(uuid) FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.increment_product_view(uuid) TO anon, authenticated, service_role;
  END IF;

  IF to_regprocedure('public.get_my_profile()') IS NULL THEN
CREATE FUNCTION public.get_my_profile()
 RETURNS profiles
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_actor uuid := (SELECT auth.uid()); v_row public.profiles;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  SELECT * INTO v_row FROM public.profiles WHERE id = v_actor;
  RETURN v_row;
END; $function$;
    REVOKE ALL ON FUNCTION public.get_my_profile() FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.get_my_profile() TO authenticated, service_role;
  END IF;

  IF to_regprocedure('public.admin_list_users()') IS NULL THEN
CREATE FUNCTION public.admin_list_users()
 RETURNS SETOF profiles
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_actor uuid := (SELECT auth.uid());
BEGIN
  IF v_actor IS NULL OR NOT public.has_role(v_actor,'admin'::app_role) THEN
    RAISE EXCEPTION 'forbidden: requiere admin'; END IF;
  RETURN QUERY SELECT * FROM public.profiles ORDER BY created_at DESC;
END; $function$;
    REVOKE ALL ON FUNCTION public.admin_list_users() FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.admin_list_users() TO authenticated, service_role;
  END IF;

  IF to_regprocedure('public.admin_get_user(uuid)') IS NULL THEN
CREATE FUNCTION public.admin_get_user(p_user_id uuid)
 RETURNS profiles
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_actor uuid := (SELECT auth.uid()); v_row public.profiles;
BEGIN
  IF v_actor IS NULL OR NOT public.has_role(v_actor,'admin'::app_role) THEN
    RAISE EXCEPTION 'forbidden: requiere admin'; END IF;
  SELECT * INTO v_row FROM public.profiles WHERE id = p_user_id;
  IF v_row.id IS NULL THEN RAISE EXCEPTION 'usuario no encontrado: %', p_user_id; END IF;
  RETURN v_row;
END; $function$;
    REVOKE ALL ON FUNCTION public.admin_get_user(uuid) FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.admin_get_user(uuid) TO authenticated, service_role;
  END IF;
END
$faltan$;

DO $verifica$
DECLARE
  v record;
  v_md5 text;
BEGIN
  FOR v IN
    SELECT * FROM (VALUES
      ('public.increment_product_view(uuid)', '76b70f3eb34463bf814706f44de91f14', true),
      ('public.get_my_profile()', '1f3f6e3a106b468c4e5d504e3c97bec0', false),
      ('public.admin_list_users()', 'b376f91149a2f5c80104eaea52b4dd4e', false),
      ('public.admin_get_user(uuid)', '93b48f57a9c43f78c24fb11b2b1c7f5a', false)
    ) AS t (firma, cuerpo, sin_sesion)
  LOOP
    v_md5 := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p WHERE p.oid = v.firma::regprocedure);
    IF v_md5 <> v.cuerpo
       OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                       WHERE p.oid = v.firma::regprocedure AND p.prosecdef AND p.proconfig = ARRAY['search_path=public, pg_temp'])
       OR has_function_privilege('anon', v.firma, 'EXECUTE') <> v.sin_sesion
       OR NOT has_function_privilege('authenticated', v.firma, 'EXECUTE')
       OR NOT has_function_privilege('service_role', v.firma, 'EXECUTE') THEN
      RAISE EXCEPTION 'FRENO: % no es la conocida (md5 %). No se aplica nada.', v.firma, v_md5;
    END IF;
  END LOOP;
END
$verifica$;
