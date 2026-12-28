-- Panel de metricas: "es admin" y "es admin con segundo factor" se separan.
--
-- 20261214220000 hizo que es_admin_aal2 comprobara solo el rol, a proposito, para
-- que cualquier admin pudiera ver las cifras agregadas del panel. El acceso se
-- queda igual; cambia el nombre con el que se pide:
--
--   es_admin_panel  rol admin vigente. Para agregados: cifras que no senalan a
--                   nadie. La usan las diez funciones de la lista de abajo.
--   es_admin_aal2   rol admin vigente y sesion con segundo factor. Para lo que
--                   ensena o cambia algo de una persona concreta.
--
-- Asi, una funcion nueva que llame a es_admin_aal2 pide lo que su nombre dice.
--
-- Que NO cambia: quien ve cada metrica, el dueno, los permisos ni el resto del
-- cuerpo de las funciones. obtener_sesiones_cuenta_panel ya pedia aal2 por su
-- cuenta y lo sigue pidiendo; obtener_metricas_admin no usa ninguna de las dos.
--
-- OBLIGACION. Un agregado nuevo del panel llama a es_admin_panel. Si una funcion
-- que no esta en la lista usa es_admin_aal2 sin comprobar su nivel a la vista, la
-- verificacion se detiene y la nombra: hay que decidir cual de las dos le toca.
--
-- NUMERO. En una base nueva las migraciones corren por numero y la ultima manda:
-- esta va despues de toda la que escriba uno de los diez. 20261229002000 vuelve a
-- escribir obtener_estadisticas_categorias con el nombre anterior, y por eso dejo
-- de llamarse 20261223110000 (asi la nombra 20261222150000). La prueba avisa si
-- entra otra. Si se revierte una de ellas, se repite esta.
--
-- No entra si es_admin_aal2 o es_admin_panel cambiaron desde que se escribio.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica.
-- Reversion: docs/rollback/20270104000000_metricas_panel_rol_y_segundo_factor_rollback.sql
-- Prueba: scripts/test-metricas-panel-segundo-factor-sql.mjs
-- Idempotente.

SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 0. Las dos comprobaciones son las que esta migracion conoce
-- ---------------------------------------------------------------------------
DO $preflight$
DECLARE
  v_aal2 text;
  v_panel text;
BEGIN
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_aal2
    FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure('actividad_panel_privada.es_admin_aal2()');
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_panel
    FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure('actividad_panel_privada.es_admin_panel()');

  -- La de 20261214220000 o la que deja este archivo.
  IF v_aal2 IS NULL OR v_aal2 NOT IN ('cdd26fea6bc464e39b278949ad3d9d72', '8e1834c67ad51c7cb613ec64862fb9f4') THEN
    RAISE EXCEPTION 'es_admin_aal2 no es la conocida (%): parte de su cuerpo vivo y rehaz esta migracion',
      coalesce(v_aal2, 'no existe');
  END IF;
  -- La crea este archivo: o todavia no existe, o es la suya.
  IF v_panel <> 'cdd26fea6bc464e39b278949ad3d9d72' THEN
    RAISE EXCEPTION 'es_admin_panel no es la conocida (%): parte de su cuerpo vivo y rehaz esta migracion', v_panel;
  END IF;
END
$preflight$;

-- ---------------------------------------------------------------------------
-- 1. Solo el rol. Es el cuerpo que es_admin_aal2 tiene desde 20261214220000
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION actividad_panel_privada.es_admin_panel() RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT (auth.jwt()->>'is_anonymous') IS DISTINCT FROM 'true'
    AND EXISTS (
      SELECT 1 FROM public.user_roles WHERE user_id = auth.uid() AND role = 'admin'
    );
$$;

COMMENT ON FUNCTION actividad_panel_privada.es_admin_panel() IS
  'Rol admin vigente, sin pedir segundo factor. Solo para agregados del panel; lo que senale a una persona usa es_admin_aal2.';

REVOKE ALL ON FUNCTION actividad_panel_privada.es_admin_panel() FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Los diez agregados pasan a llamarla. Se parte de su cuerpo vivo y solo
--    cambia ese nombre; CREATE OR REPLACE conserva dueno, permisos y comentario
-- ---------------------------------------------------------------------------
DO $agregados$
DECLARE
  v_firma text;
  v_funcion regprocedure;
  v_definicion text;
BEGIN
  FOREACH v_firma IN ARRAY ARRAY[
    'public.obtener_activacion_panel()',
    'public.obtener_actividad_panel(date, date)',
    'public.obtener_estadisticas_categorias()',
    'public.obtener_estadisticas_dominio_panel()',
    'public.obtener_estadisticas_ventas_chat()',
    'public.obtener_interacciones_panel()',
    'public.obtener_interacciones_secciones_panel()',
    'public.obtener_presencia_panel()',
    'public.obtener_recorrido_compra_panel()',
    'public.obtener_respuesta_consultas_panel()'
  ] LOOP
    v_funcion := to_regprocedure(v_firma);
    IF v_funcion IS NULL THEN
      RAISE EXCEPTION 'falta %: aplica antes las migraciones del panel', v_firma;
    END IF;
    v_definicion := pg_catalog.pg_get_functiondef(v_funcion);
    IF strpos(v_definicion, 'actividad_panel_privada.es_admin_aal2()') > 0 THEN
      EXECUTE replace(v_definicion,
        'actividad_panel_privada.es_admin_aal2()', 'actividad_panel_privada.es_admin_panel()');
    END IF;
  END LOOP;
END
$agregados$;

-- ---------------------------------------------------------------------------
-- 3. es_admin_aal2 vuelve a pedir lo que dice su nombre
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION actividad_panel_privada.es_admin_aal2() RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(auth.jwt()->>'aal', '') = 'aal2' AND actividad_panel_privada.es_admin_panel();
$$;

COMMENT ON FUNCTION actividad_panel_privada.es_admin_aal2() IS
  'Rol admin vigente y sesion con segundo factor (aal2). Para agregados del panel, es_admin_panel.';

-- ---------------------------------------------------------------------------
-- 4. Verificacion: si algo no quedo como se dice arriba, no se aplica nada
-- ---------------------------------------------------------------------------
DO $verify$
DECLARE
  v_agregados constant text[] := ARRAY[
    'obtener_activacion_panel', 'obtener_actividad_panel', 'obtener_estadisticas_categorias',
    'obtener_estadisticas_dominio_panel', 'obtener_estadisticas_ventas_chat', 'obtener_interacciones_panel',
    'obtener_interacciones_secciones_panel', 'obtener_presencia_panel', 'obtener_recorrido_compra_panel',
    'obtener_respuesta_consultas_panel'];
  v_pendientes text;
  v_rol text;
BEGIN
  SELECT string_agg(a.nombre, ', ' ORDER BY a.nombre) INTO v_pendientes
    FROM unnest(v_agregados) AS a (nombre)
   WHERE NOT EXISTS (
     SELECT 1 FROM pg_catalog.pg_proc p
      WHERE p.pronamespace = 'public'::regnamespace AND p.proname = a.nombre AND p.prosecdef
        AND strpos(p.prosrc, 'actividad_panel_privada.es_admin_panel()') > 0
        AND strpos(p.prosrc, 'es_admin_aal2') = 0);
  IF v_pendientes IS NOT NULL THEN
    RAISE EXCEPTION 'agregados del panel que no piden el rol con es_admin_panel: %', v_pendientes;
  END IF;

  -- Quien mas usa es_admin_aal2 tiene que comprobar su nivel a la vista.
  SELECT string_agg(p.oid::regprocedure::text, ', ' ORDER BY p.oid::regprocedure::text) INTO v_pendientes
    FROM pg_catalog.pg_proc p
   WHERE p.prokind = 'f' AND strpos(p.prosrc, 'es_admin_aal2') > 0 AND strpos(p.prosrc, $$->>'aal'$$) = 0;
  IF v_pendientes IS NOT NULL THEN
    RAISE EXCEPTION 'usan es_admin_aal2 y esta migracion no las conoce: %. Si son agregados, es_admin_panel; si no, que comprueben aal2 a la vista',
      v_pendientes;
  END IF;

  IF (SELECT strpos(p.prosrc, $$= 'aal2'$$) FROM pg_catalog.pg_proc p
       WHERE p.oid = 'actividad_panel_privada.es_admin_aal2()'::regprocedure) = 0 THEN
    RAISE EXCEPTION 'es_admin_aal2 no quedo pidiendo aal2';
  END IF;

  FOREACH v_rol IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF has_function_privilege(v_rol, 'actividad_panel_privada.es_admin_panel()', 'EXECUTE')
       OR has_function_privilege(v_rol, 'actividad_panel_privada.es_admin_aal2()', 'EXECUTE') THEN
      RAISE EXCEPTION '% puede llamar a las comprobaciones del panel', v_rol;
    END IF;
  END LOOP;
END
$verify$;
