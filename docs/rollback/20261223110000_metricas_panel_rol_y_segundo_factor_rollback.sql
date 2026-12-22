-- Reversion de 20261223110000_metricas_panel_rol_y_segundo_factor.
--
-- es_admin_aal2 vuelve a comprobar solo el rol, como la dejo 20261214220000, y
-- toda funcion que use es_admin_panel vuelve a llamarla por el nombre anterior,
-- tambien las que se hayan creado despues. Nadie gana ni pierde acceso a las
-- cifras agregadas. No toca filas y se puede repetir.

SET LOCAL lock_timeout = '5s';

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
