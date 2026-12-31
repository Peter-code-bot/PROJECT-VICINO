-- Bitácora: desconectar una cuenta de Instagram o Messenger desde el panel deja su renglón, como conectarla, pausarla o
-- reactivarla (20261231003700).
--
--   disconnect_meta_channel      quién, cuál, de qué negocio (userId) y en qué plataforma
--
-- Lo escribe eliminar_canal_meta, en la misma transacción que el cambio, igual que eliminar_canal_whatsapp: si el renglón no se
-- puede escribir, la cuenta no se quita. No lleva el identificador de la cuenta ni su nombre. No es un disparador, porque la fila
-- también se va cuando su tienda la quita desde «Mis redes» o cierra su cuenta, y eso no lo hace el equipo.
--
-- Qué NO cambia: quién puede hacerlo, lo que contesta, los permisos ni ninguna fila. Lo de antes no se anota. No cambia los tipos.
--
-- ORDEN CON LA WEB: da igual. La web no cambia.
-- FRENO. La función tiene que ser la que dejó 20261231001100, o esta.
-- Sin BEGIN/COMMIT: la transacción la pone quien la aplica. Se puede repetir.
-- Reversión: docs/rollback/20261231006000_bitacora_al_desconectar_una_cuenta_rollback.sql. Va antes que la de 20261231001100.
-- Prueba: scripts/test-desconectar-una-cuenta-bitacora-sql.ts

SET LOCAL lock_timeout = '5s';
DO $freno$
DECLARE
  v_md5 TEXT := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
                  WHERE p.oid = to_regprocedure('public.eliminar_canal_meta(uuid)'));
BEGIN
  IF v_md5 IS NULL OR v_md5 NOT IN ('9d81d714b15fa4a94888e396bed19688', '84f2473e2b2afda64387b52a5b057ec8') THEN
    RAISE EXCEPTION 'eliminar_canal_meta no es la revisada (md5 %). No se aplica nada.', v_md5;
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
  v_cuenta public.canales_meta%ROWTYPE;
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

  DELETE FROM public.canales_meta WHERE id = p_canal_id RETURNING * INTO v_cuenta;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  -- Se anota aqui, en la misma transaccion que el cambio.
  INSERT INTO public.audit_log (actor_id, action, target_type, target_id, metadata)
  VALUES (v_uid, 'disconnect_meta_channel', 'meta_channel', p_canal_id::text,
          jsonb_build_object('userId', v_cuenta.negocio_id, 'plataforma', v_cuenta.plataforma));

  RETURN jsonb_build_object(
    'pagina_id', v_cuenta.pagina_id,
    'quedan',    EXISTS (SELECT 1 FROM public.canales_meta WHERE pagina_id = v_cuenta.pagina_id)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.eliminar_canal_meta(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.eliminar_canal_meta(UUID) TO authenticated;

DO $verifica$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                  WHERE p.oid = to_regprocedure('public.eliminar_canal_meta(uuid)') AND p.prosecdef
                    AND md5(replace(p.prosrc, chr(13), '')) = '84f2473e2b2afda64387b52a5b057ec8'
                    AND p.proconfig = ARRAY['search_path=""']) THEN
    RAISE EXCEPTION 'eliminar_canal_meta: no quedó como se esperaba';
  END IF;
  IF has_function_privilege('anon', 'public.eliminar_canal_meta(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.eliminar_canal_meta(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'eliminar_canal_meta: los permisos no son los de antes';
  END IF;
END
$verifica$;
