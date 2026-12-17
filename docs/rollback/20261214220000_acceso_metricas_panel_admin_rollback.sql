CREATE OR REPLACE FUNCTION actividad_panel_privada.es_admin_aal2() RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(auth.jwt()->>'aal', '') = 'aal2' AND EXISTS (
    SELECT 1 FROM public.user_roles WHERE user_id = auth.uid() AND role = 'admin'
  );
$$;

COMMENT ON FUNCTION actividad_panel_privada.es_admin_aal2() IS NULL;
