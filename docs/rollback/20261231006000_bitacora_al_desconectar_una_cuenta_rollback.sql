-- Revierte 20261231006000_bitacora_al_desconectar_una_cuenta.sql: eliminar_canal_meta vuelve a como la dejó 20261231001100. Los renglones ya
-- anotados se quedan. Se puede repetir. Va antes que la reversión de 20261231001100.

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v_md5 TEXT := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
                  WHERE p.oid = to_regprocedure('public.eliminar_canal_meta(uuid)'));
BEGIN
  IF v_md5 IS NULL OR v_md5 NOT IN ('9d81d714b15fa4a94888e396bed19688', '84f2473e2b2afda64387b52a5b057ec8') THEN
    RAISE EXCEPTION 'eliminar_canal_meta no es la revisada (md5 %). No se revierte nada.', v_md5;
  END IF;
END
$freno$;

CREATE OR REPLACE FUNCTION public.eliminar_canal_meta(p_canal_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid    UUID := auth.uid();
  v_pagina TEXT;
BEGIN
  IF v_uid IS NULL OR NOT public.has_role(v_uid, 'admin'::public.app_role) THEN
    RAISE EXCEPTION 'Solo un administrador puede desconectar cuentas.' USING ERRCODE = '42501';
  END IF;

  -- Que no se cruce con un aviso que esta guardando en estas conversaciones.
  PERFORM pg_advisory_xact_lock(hashtext('meta:webhook'));

  -- La que conecto su tienda y no ha soltado, solo ella. Es la regla del panel: aqui, por si cambia mientras la mira.
  IF EXISTS (SELECT 1 FROM public.canales_meta WHERE id = p_canal_id AND origen = 'vendedor' AND conexion <> 'desconectada') THEN
    RAISE EXCEPTION E'Esta cuenta la conect\u00f3 su tienda: solo ella la desconecta, desde \u00abMis redes\u00bb. Aqu\u00ed la puedes pausar.'
      USING ERRCODE = '22023';
  END IF;

  DELETE FROM public.canales_meta WHERE id = p_canal_id RETURNING pagina_id INTO v_pagina;
  IF v_pagina IS NULL THEN
    RETURN NULL;
  END IF;

  RETURN jsonb_build_object(
    'pagina_id', v_pagina,
    'quedan',    EXISTS (SELECT 1 FROM public.canales_meta WHERE pagina_id = v_pagina)
  );
END;
$$;

DO $verifica$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                  WHERE p.oid = to_regprocedure('public.eliminar_canal_meta(uuid)') AND p.prosecdef
                    AND md5(replace(p.prosrc, chr(13), '')) = '9d81d714b15fa4a94888e396bed19688'
                    AND p.proconfig = ARRAY['search_path=""']) THEN
    RAISE EXCEPTION 'eliminar_canal_meta: no quedó como se esperaba';
  END IF;
  IF has_function_privilege('anon', 'public.eliminar_canal_meta(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.eliminar_canal_meta(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'eliminar_canal_meta: los permisos no son los de antes';
  END IF;
END
$verifica$;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231006000';

COMMIT;
