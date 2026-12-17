-- Conserva el nombre histórico que usan las dos RPC del resumen administrativo.
-- CREATE OR REPLACE conserva el propietario y los permisos de la función privada.
CREATE OR REPLACE FUNCTION actividad_panel_privada.es_admin_aal2() RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT (auth.jwt()->>'is_anonymous') IS DISTINCT FROM 'true'
    AND EXISTS (
      SELECT 1 FROM public.user_roles WHERE user_id = auth.uid() AND role = 'admin'
    );
$$;

COMMENT ON FUNCTION actividad_panel_privada.es_admin_aal2() IS
  'Comprueba el rol admin vigente para los agregados del panel. El nombre conserva la referencia de las RPC existentes.';
