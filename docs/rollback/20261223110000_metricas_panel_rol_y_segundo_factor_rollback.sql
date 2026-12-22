-- Reversion de 20261223110000_metricas_panel_rol_y_segundo_factor.
--
-- es_admin_aal2 vuelve a comprobar solo el rol, como la dejo 20261214220000, y
-- toda funcion que use es_admin_panel vuelve a llamarla por el nombre anterior,
-- tambien las que se hayan creado despues. Nadie gana ni pierde acceso a las
-- cifras agregadas. No toca filas y se puede repetir.
--
-- Se detiene, sin cambiar nada, si alguna de las dos comprobaciones cambio
-- despues o si una funcion posterior se fia de es_admin_aal2 para pedir el
-- segundo factor: con esta reversion dejaria de pedirlo.

SET LOCAL lock_timeout = '5s';

DO $preflight$
DECLARE
  v_solo_rol constant text := 'cdd26fea6bc464e39b278949ad3d9d72';
  v_aal2 text;
  v_panel text;
  v_otras text;
BEGIN
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_aal2
    FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure('actividad_panel_privada.es_admin_aal2()');
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_panel
    FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure('actividad_panel_privada.es_admin_panel()');

  -- La que dejo la migracion, o la de antes si esto ya se corrio.
  IF v_aal2 IS NULL OR v_aal2 NOT IN ('8e1834c67ad51c7cb613ec64862fb9f4', v_solo_rol) THEN
    RAISE EXCEPTION 'es_admin_aal2 cambio despues de la migracion (%): revierte a mano desde su cuerpo vivo',
      coalesce(v_aal2, 'no existe');
  END IF;
  IF v_panel <> v_solo_rol THEN
    RAISE EXCEPTION 'es_admin_panel cambio despues de la migracion (%): revierte a mano desde su cuerpo vivo', v_panel;
  END IF;

  -- Los diez agregados pueden haber vuelto con el nombre anterior: con esta reversion quedan como estaban.
  SELECT string_agg(p.oid::regprocedure::text, ', ' ORDER BY p.oid::regprocedure::text) INTO v_otras
    FROM pg_catalog.pg_proc p
   WHERE v_aal2 <> v_solo_rol
     AND p.prokind = 'f' AND strpos(p.prosrc, 'es_admin_aal2') > 0 AND strpos(p.prosrc, $$->>'aal'$$) = 0
     AND NOT (p.pronamespace = 'public'::regnamespace AND p.proname IN (
       'obtener_activacion_panel', 'obtener_actividad_panel', 'obtener_estadisticas_categorias',
       'obtener_estadisticas_dominio_panel', 'obtener_estadisticas_ventas_chat', 'obtener_interacciones_panel',
       'obtener_interacciones_secciones_panel', 'obtener_presencia_panel', 'obtener_recorrido_compra_panel',
       'obtener_respuesta_consultas_panel'));
  IF v_otras IS NOT NULL THEN
    RAISE EXCEPTION 'con esta reversion dejarian de pedir segundo factor: %. Que lo comprueben a la vista antes de revertir',
      v_otras;
  END IF;
END
$preflight$;

CREATE OR REPLACE FUNCTION actividad_panel_privada.es_admin_aal2() RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT (auth.jwt()->>'is_anonymous') IS DISTINCT FROM 'true'
    AND EXISTS (
      SELECT 1 FROM public.user_roles WHERE user_id = auth.uid() AND role = 'admin'
    );
$$;

COMMENT ON FUNCTION actividad_panel_privada.es_admin_aal2() IS
  'Comprueba el rol admin vigente para los agregados del panel. El nombre conserva la referencia de las RPC existentes.';

DO $agregados$
DECLARE
  v_funcion regprocedure;
BEGIN
  FOR v_funcion IN
    SELECT p.oid::regprocedure FROM pg_catalog.pg_proc p
     WHERE p.prokind = 'f' AND strpos(p.prosrc, 'actividad_panel_privada.es_admin_panel()') > 0
     ORDER BY p.oid
  LOOP
    EXECUTE replace(pg_catalog.pg_get_functiondef(v_funcion),
      'actividad_panel_privada.es_admin_panel()', 'actividad_panel_privada.es_admin_aal2()');
  END LOOP;

  IF EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
              WHERE strpos(p.prosrc, 'es_admin_panel') > 0
                AND p.oid IS DISTINCT FROM to_regprocedure('actividad_panel_privada.es_admin_panel()')) THEN
    RAISE EXCEPTION 'alguna funcion sigue llamando a es_admin_panel: no se puede retirar';
  END IF;
END
$agregados$;

DROP FUNCTION IF EXISTS actividad_panel_privada.es_admin_panel();
