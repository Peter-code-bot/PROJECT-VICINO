-- "Mis redes": que tiendas pueden conectar las suyas lo cambia solo el servidor, que antes pide la clave de seguridad del panel, y
-- el panel las lee de la lista misma.
--
--   habilitar_redes_de_vendedor(quien, tienda, si o no)   nueva. Las mismas reglas de la de siempre, a nombre de quien le digan,
--                                                         que tiene que ser administrador. Solo la llama el servidor.
--   habilitar_redes_de_vendedor(tienda, si o no)          la de siempre, que sabe quien es por su sesion: el servidor no trae
--                                                         ninguna. Se queda igual, pero ya no la llama nadie de fuera.
--   tiendas_habilitadas_para_redes()                      nueva. Cuales estan en la lista. Solo la llama el servidor, para el panel.
--
-- La lista (redes_privadas.habilitados) no se toca. Cada cambio deja en audit_log el mismo renglon, con quien lo hizo: es su
-- historia, y no dice quien esta.
--
-- ORDEN CON LA WEB: da igual mientras «Mis redes» siga apagada, porque nadie llega a la pantalla de esa lista. Ya encendida,
-- mientras falte una de las dos, agregar o quitar una tienda falla sin cambiar nada; y si la que falta es esta, la pantalla dice
-- que no pudo cargar la lista. Lo demas sigue igual: abrir a todas, conectar, soltar, recibir y contestar no pasan por aqui.
--
-- FRENO. La de siempre tiene que ser la de 20261228000000, y las dos nuevas no estar, o ser estas.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261231001300_lista_de_tiendas_con_clave_rollback.sql. Va antes que la de 20261228000000.
-- Prueba: scripts/test-lista-de-tiendas-con-clave-sql.ts.

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v     RECORD;
  v_md5 TEXT;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      -- La de siempre no cambia de cuerpo: solo de permisos.
      ('public.habilitar_redes_de_vendedor(uuid,boolean)',      'ba3e26b1c7e83d5a5db4d3cf4dcf8e5c', 'ba3e26b1c7e83d5a5db4d3cf4dcf8e5c'),
      ('public.habilitar_redes_de_vendedor(uuid,uuid,boolean)', NULL,                               '4a5dd8b5e3ab73d6bf46ef5ac91a55a0'),
      ('public.tiendas_habilitadas_para_redes()',               NULL,                               '58df809878479e803788c50b34f41b81')
    ) t(funcion, vigente, nueva)
  LOOP
    v_md5 := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure(v.funcion));
    IF v_md5 IS DISTINCT FROM v.vigente AND v_md5 IS DISTINCT FROM v.nueva THEN
      RAISE EXCEPTION 'redes: el cuerpo vivo de % no es el revisado (md5 %). No se aplica nada.', v.funcion, coalesce(v_md5, 'no esta');
    END IF;
  END LOOP;
END
$freno$;

-- Ningun dato se puede omitir: con los que le llegan, PostgREST sabe cual de las dos es.
CREATE OR REPLACE FUNCTION public.habilitar_redes_de_vendedor(p_actor_id UUID, p_negocio_id UUID, p_habilitado BOOLEAN)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_actor_id IS NULL THEN
    RAISE EXCEPTION 'Falta quien lo pide.' USING ERRCODE = '22023';
  END IF;
  -- Directo en user_roles: sin sesion, has_role contesta que no de cualquiera.
  IF NOT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = p_actor_id AND role = 'admin'::public.app_role) THEN
    RAISE EXCEPTION 'Solo un administrador puede habilitar esto.' USING ERRCODE = '42501';
  END IF;
  -- Sacar a alguien se puede aunque ya no venda.
  IF p_habilitado IS NULL OR NOT EXISTS (
       SELECT 1 FROM public.profiles WHERE id = p_negocio_id AND (es_vendedor IS TRUE OR NOT p_habilitado)) THEN
    RAISE EXCEPTION 'Ese perfil no existe o no tiene el modo vendedor activo.' USING ERRCODE = '22023';
  END IF;
  INSERT INTO redes_privadas.habilitados (negocio_id, habilitado, habilitado_por)
  VALUES (p_negocio_id, p_habilitado, p_actor_id)
  ON CONFLICT (negocio_id) DO UPDATE
     SET habilitado = EXCLUDED.habilitado, habilitado_por = EXCLUDED.habilitado_por, updated_at = now();
  -- Se anota aqui, en la misma transaccion que el cambio.
  INSERT INTO public.audit_log (actor_id, action, target_type, target_id, metadata)
  VALUES (p_actor_id, 'redes.habilitar', 'profile', p_negocio_id::text, jsonb_build_object('habilitado', p_habilitado));
END;
$$;

-- Un solo valor, y no filas: PostgREST las corta en mil.
CREATE OR REPLACE FUNCTION public.tiendas_habilitadas_para_redes()
RETURNS UUID[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(array_agg(negocio_id ORDER BY updated_at DESC, negocio_id), '{}'::uuid[])
    FROM redes_privadas.habilitados WHERE habilitado;
$$;

COMMENT ON FUNCTION public.habilitar_redes_de_vendedor(UUID, UUID, BOOLEAN) IS
  'Mete o saca a una tienda de las que pueden conectar sus redes, a nombre de un administrador (p_actor_id). Solo la llama el servidor, que antes pide la clave de seguridad del panel.';
COMMENT ON FUNCTION public.habilitar_redes_de_vendedor(UUID, BOOLEAN) IS
  'Sin uso desde 20261231001300, y nadie de fuera la puede llamar. La lista se cambia con la que recibe p_actor_id.';
COMMENT ON FUNCTION public.tiendas_habilitadas_para_redes() IS
  'Las tiendas que estan en la lista de las que pueden conectar sus redes, la ultima que se agrego primero. Solo la llama el servidor, para el panel.';

REVOKE ALL ON FUNCTION public.habilitar_redes_de_vendedor(UUID, BOOLEAN)       FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.habilitar_redes_de_vendedor(UUID, UUID, BOOLEAN) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.tiendas_habilitadas_para_redes()                 FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.habilitar_redes_de_vendedor(UUID, UUID, BOOLEAN) TO service_role;
GRANT EXECUTE ON FUNCTION public.tiendas_habilitadas_para_redes()                 TO service_role;

-- Lo que tiene que quedar. Si algo no cuadra, no se aplica nada.
DO $verify$
DECLARE
  v     RECORD;
  v_rol TEXT;
BEGIN
  -- `rol` es el unico de fuera que la llama; vacio, ninguno.
  FOR v IN SELECT * FROM (VALUES
      ('public.habilitar_redes_de_vendedor(uuid,boolean)',      'ba3e26b1c7e83d5a5db4d3cf4dcf8e5c', NULL),
      ('public.habilitar_redes_de_vendedor(uuid,uuid,boolean)', '4a5dd8b5e3ab73d6bf46ef5ac91a55a0', 'service_role'),
      ('public.tiendas_habilitadas_para_redes()',               '58df809878479e803788c50b34f41b81', 'service_role')
    ) t(funcion, cuerpo, rol)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                    WHERE p.oid = to_regprocedure(v.funcion) AND p.prosecdef AND p.pronargdefaults = 0
                      AND md5(replace(p.prosrc, chr(13), '')) = v.cuerpo AND p.proconfig @> ARRAY['search_path=""']
                      -- El mismo dueno que la lista: corre con sus permisos.
                      AND p.proowner = (SELECT c.relowner FROM pg_catalog.pg_class c WHERE c.oid = 'redes_privadas.habilitados'::regclass)) THEN
      RAISE EXCEPTION '%: no quedo como se esperaba', v.funcion;
    END IF;
    FOREACH v_rol IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
      IF has_function_privilege(v_rol, v.funcion, 'EXECUTE') <> (v_rol IS NOT DISTINCT FROM v.rol) THEN
        RAISE EXCEPTION '%: permisos inesperados para %', v.funcion, v_rol;
      END IF;
    END LOOP;
  END LOOP;
END
$verify$;

NOTIFY pgrst, 'reload schema';
