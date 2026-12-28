-- "Mis redes": lo que el equipo hacia con consultas a mano cuando alguien pide que se borre lo suyo, desde /admin/redes.
--
--   solicitudes_de_borrado_abiertas()                 las que llegaron por Meta y siguen abiertas, de la mas vieja a la mas nueva.
--                                                     No dice de quien son.
--   buscar_conversacion_para_vaciar(quien, palabra)   la conversacion de quien acaba de mandar una palabra inventada a una tienda.
--                                                     Contesta lo justo para reconocerla, y nunca lo que se escribio.
--   vaciar_conversacion_de_red(quien, red, id)        la vacia, con redes_privadas.vaciar_conversacion, la de siempre.
--   cerrar_solicitud_de_borrado(quien, codigo)        termina una de la que no se encontro nada. Las demas las termina la tarea de
--                                                     la madrugada, cuando ya borro.
--
-- Las cuatro las llama solo el servidor. Las tres que reciben quien, a nombre de un administrador: antes pide la clave de
-- seguridad del panel. Cada una deja su renglon en audit_log, en la misma transaccion y sin la palabra, el nombre ni el numero.
--
-- No crea tablas ni cambia ninguna funcion de las que ya estan.
--
-- ORDEN CON LA WEB: esta primero. Con la web de antes no cambia nada. Con la nueva y sin esta, la pantalla dice que no pudo cargar
-- las solicitudes; lo demas sigue igual.
--
-- FRENO. vaciar_conversacion tiene que ser la de 20261231001100, y las cuatro nuevas no estar, o ser estas.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261231006100_solicitudes_de_borrado_en_el_panel_rollback.sql. Va antes que la de 20261231001100.
-- Prueba: scripts/test-solicitudes-de-borrado-en-el-panel-sql.ts.

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v     RECORD;
  v_md5 TEXT;
BEGIN
  IF to_regclass('redes_privadas.solicitudes_de_borrado') IS NULL THEN
    RAISE EXCEPTION 'Falta 20261229000300_avisos_de_meta.';
  END IF;
  FOR v IN SELECT * FROM (VALUES
      ('redes_privadas.vaciar_conversacion(text,uuid,timestamptz)', 'bb1c4c2caaf2519ad5cc5835c1ce68ab', 'bb1c4c2caaf2519ad5cc5835c1ce68ab'),
      ('public.solicitudes_de_borrado_abiertas()',                  NULL,      'f154e4e5260296be5114902b6318d3bc'),
      ('public.buscar_conversacion_para_vaciar(uuid,text)',         NULL,      '6c46f75bb4417b86fad90f59258cacd2'),
      ('public.vaciar_conversacion_de_red(uuid,text,uuid)',         NULL,      '70c705a333b63478e80744005b00887f'),
      ('public.cerrar_solicitud_de_borrado(uuid,text)',             NULL,      '7fd33eec9072c43bdc9b30e95e3e644f')
    ) t(funcion, vigente, nueva)
  LOOP
    v_md5 := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure(v.funcion));
    IF v_md5 IS DISTINCT FROM v.vigente AND v_md5 IS DISTINCT FROM v.nueva THEN
      RAISE EXCEPTION 'redes: el cuerpo vivo de % no es el revisado (md5 %). No se aplica nada.', v.funcion, coalesce(v_md5, 'no esta');
    END IF;
  END LOOP;
END
$freno$;

-- Un solo valor, y no filas: PostgREST las corta en mil. `redes` sale de las llaves de esa persona: la solicitud no la dice.
-- `sin_anotar`: cuentas conectadas de las que no se sabe quien las conecto. Mientras haya una, puede ser de quien lo pide.
CREATE OR REPLACE FUNCTION public.solicitudes_de_borrado_abiertas()
RETURNS JSONB LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'sin_anotar', (SELECT count(*) FROM redes_privadas.llaves WHERE estado = 'activa' AND usuario_meta_id IS NULL),
    'solicitudes', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'codigo', s.codigo, 'encontrada', s.encontrada, 'recibida_at', s.recibida_at,
               'redes', (SELECT coalesce(jsonb_agg(DISTINCT l.red), '[]'::jsonb) FROM redes_privadas.llaves l
                          WHERE l.usuario_meta_id = s.usuario_meta_id AND l.created_at <= s.firmada_at + interval '1 minute'))
             ORDER BY s.recibida_at, s.codigo)
        FROM redes_privadas.solicitudes_de_borrado s WHERE s.terminada_at IS NULL), '[]'::jsonb));
$$;

-- La palabra se inventa en ese momento, y la persona la manda desde su cuenta: asi se sabe que es suya. Por eso no puede ser corta
-- ni salir en muchas conversaciones: con una de todos los dias se podria saber quien la escribio.
CREATE OR REPLACE FUNCTION public.buscar_conversacion_para_vaciar(p_actor_id UUID, p_palabra TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_encontradas JSONB;
  v_cuantas     INTEGER;
BEGIN
  IF p_actor_id IS NULL THEN
    RAISE EXCEPTION 'Falta quien lo pide.' USING ERRCODE = '22023';
  END IF;
  -- Directo en user_roles: sin sesion, has_role contesta que no de cualquiera.
  IF NOT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = p_actor_id AND role = 'admin'::public.app_role) THEN
    RAISE EXCEPTION 'Solo un administrador puede hacer esto.' USING ERRCODE = '42501';
  END IF;
  IF p_palabra IS NULL OR length(p_palabra) NOT BETWEEN 8 AND 40 OR p_palabra ~ '\s' THEN
    RAISE EXCEPTION 'Usa una sola palabra inventada, de 8 a 40 letras.' USING ERRCODE = '22023';
  END IF;

  WITH mensajes AS (
    SELECT v.id, v.plataforma AS red, v.negocio_id, v.nombre_perfil, v.usuario_perfil, NULL::text AS wa_id, m.marca_tiempo
      FROM public.mensajes_meta m JOIN public.conversaciones_meta v ON v.id = m.conversacion_id
     WHERE m.direccion = 'entrante' AND m.created_at > now() - interval '7 days'
       AND position(lower(p_palabra) IN lower(m.texto)) > 0
    UNION ALL
    SELECT v.id, 'whatsapp', v.negocio_id, v.nombre_perfil, v.usuario_perfil, v.wa_id, m.marca_tiempo
      FROM public.mensajes_whatsapp m JOIN public.conversaciones_whatsapp v ON v.id = m.conversacion_id
     WHERE m.direccion = 'entrante' AND m.created_at > now() - interval '7 days'
       AND position(lower(p_palabra) IN lower(m.texto)) > 0
  ), conversaciones AS (
    SELECT id, red, negocio_id, nombre_perfil, usuario_perfil, wa_id, max(marca_tiempo) AS escribio_at
      FROM mensajes GROUP BY id, red, negocio_id, nombre_perfil, usuario_perfil, wa_id
  )
  SELECT count(*),
         coalesce(jsonb_agg(jsonb_build_object(
           'id', c.id, 'red', c.red,
           'tienda', public.profile_public_name(p.nombre, p.es_vendedor, p.seller_type, p.nombre_negocio),
           'nombre', c.nombre_perfil, 'usuario', c.usuario_perfil,
           -- Del numero, lo justo para compararlo.
           'termina_en', right(c.wa_id, 4),
           'escribio_at', c.escribio_at) ORDER BY c.escribio_at DESC, c.id), '[]'::jsonb)
    INTO v_cuantas, v_encontradas
    FROM conversaciones c JOIN public.profiles p ON p.id = c.negocio_id;

  INSERT INTO public.audit_log (actor_id, action, target_type, metadata)
  VALUES (p_actor_id, 'redes.buscar_conversacion', 'conversacion_de_red', jsonb_build_object('encontradas', v_cuantas));
  RETURN jsonb_build_object('demasiadas', v_cuantas > 5, 'conversaciones', CASE WHEN v_cuantas > 5 THEN '[]'::jsonb ELSE v_encontradas END);
END;
$$;

CREATE OR REPLACE FUNCTION public.vaciar_conversacion_de_red(p_actor_id UUID, p_red TEXT, p_conversacion_id UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_negocio UUID;
BEGIN
  IF p_actor_id IS NULL THEN
    RAISE EXCEPTION 'Falta quien lo pide.' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = p_actor_id AND role = 'admin'::public.app_role) THEN
    RAISE EXCEPTION 'Solo un administrador puede hacer esto.' USING ERRCODE = '42501';
  END IF;
  SELECT negocio_id INTO v_negocio FROM (
    SELECT id, plataforma AS red, negocio_id FROM public.conversaciones_meta
    UNION ALL
    SELECT id, 'whatsapp', negocio_id FROM public.conversaciones_whatsapp) v
   WHERE v.id = p_conversacion_id AND v.red = p_red;
  IF NOT FOUND THEN
    RAISE EXCEPTION E'Esa conversaci\u00f3n ya no est\u00e1. B\u00fascala otra vez.' USING ERRCODE = '22023';
  END IF;
  -- Toma el candado, sigue a la conversacion con la que se junto y se lleva tambien lo que traian de ella los avisos.
  PERFORM redes_privadas.vaciar_conversacion(p_red, p_conversacion_id);
  INSERT INTO public.audit_log (actor_id, action, target_type, target_id, metadata)
  VALUES (p_actor_id, 'redes.vaciar_conversacion', 'conversacion_de_red', p_conversacion_id::text,
          jsonb_build_object('red', p_red, 'userId', v_negocio));
END;
$$;

CREATE OR REPLACE FUNCTION public.cerrar_solicitud_de_borrado(p_actor_id UUID, p_codigo TEXT)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_solicitud RECORD;
BEGIN
  IF p_actor_id IS NULL THEN
    RAISE EXCEPTION 'Falta quien lo pide.' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = p_actor_id AND role = 'admin'::public.app_role) THEN
    RAISE EXCEPTION 'Solo un administrador puede hacer esto.' USING ERRCODE = '42501';
  END IF;
  SELECT encontrada, usuario_meta_id, firmada_at INTO v_solicitud
    FROM redes_privadas.solicitudes_de_borrado WHERE codigo = p_codigo AND terminada_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION E'Esa solicitud ya no est\u00e1 abierta.' USING ERRCODE = '22023';
  END IF;
  -- De esta si hay algo que borrar. La tarea la termina cuando ya no queda nada.
  IF v_solicitud.encontrada THEN
    RAISE EXCEPTION 'Esa la termina la tarea de la madrugada, cuando acabe de borrar.' USING ERRCODE = '22023';
  END IF;
  -- Una cuenta se pudo anotar a su nombre despues de que llego: falta repetir la solicitud para que se borre.
  IF EXISTS (SELECT 1 FROM redes_privadas.llaves
              WHERE usuario_meta_id = v_solicitud.usuario_meta_id AND created_at <= v_solicitud.firmada_at + interval '1 minute') THEN
    RAISE EXCEPTION E'Ya hay una cuenta anotada a su nombre: repite la solicitud, como dice la gu\u00eda.' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM redes_privadas.llaves WHERE estado = 'activa' AND usuario_meta_id IS NULL) THEN
    RAISE EXCEPTION E'Hay cuentas conectadas sin anotar de qui\u00e9n son, y una puede ser suya. Rev\u00edsalas primero, como dice la gu\u00eda.' USING ERRCODE = '22023';
  END IF;
  UPDATE redes_privadas.solicitudes_de_borrado SET terminada_at = now(), usuario_meta_id = NULL WHERE codigo = p_codigo;
  INSERT INTO public.audit_log (actor_id, action, target_type, target_id)
  VALUES (p_actor_id, 'redes.cerrar_solicitud', 'solicitud_de_borrado', p_codigo);
END;
$$;

COMMENT ON FUNCTION public.solicitudes_de_borrado_abiertas() IS
  'Las solicitudes de borrado que llegaron por Meta y siguen abiertas, sin decir de quien son. Solo la llama el servidor, para el panel.';
COMMENT ON FUNCTION public.buscar_conversacion_para_vaciar(UUID, TEXT) IS
  'La conversacion de quien acaba de mandar esa palabra a una tienda, sin lo que se escribio. A nombre de un administrador. Solo la llama el servidor, que antes pide la clave de seguridad del panel.';
COMMENT ON FUNCTION public.vaciar_conversacion_de_red(UUID, TEXT, UUID) IS
  'Vacia la conversacion de quien pidio que se borre lo que le escribio a una tienda. A nombre de un administrador. Solo la llama el servidor, que antes pide la clave de seguridad del panel.';
COMMENT ON FUNCTION public.cerrar_solicitud_de_borrado(UUID, TEXT) IS
  'Termina una solicitud de la que no se encontro nada. A nombre de un administrador. Solo la llama el servidor, que antes pide la clave de seguridad del panel.';

DO $permisos$
DECLARE
  v_funcion TEXT;
BEGIN
  FOREACH v_funcion IN ARRAY ARRAY[
    'public.solicitudes_de_borrado_abiertas()',
    'public.buscar_conversacion_para_vaciar(uuid,text)',
    'public.vaciar_conversacion_de_red(uuid,text,uuid)',
    'public.cerrar_solicitud_de_borrado(uuid,text)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', v_funcion);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', v_funcion);
  END LOOP;
END
$permisos$;

-- Lo que tiene que quedar. Si algo no cuadra, no se aplica nada.
DO $verify$
DECLARE
  v     RECORD;
  v_rol TEXT;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('public.solicitudes_de_borrado_abiertas()',          'f154e4e5260296be5114902b6318d3bc'),
      ('public.buscar_conversacion_para_vaciar(uuid,text)', '6c46f75bb4417b86fad90f59258cacd2'),
      ('public.vaciar_conversacion_de_red(uuid,text,uuid)', '70c705a333b63478e80744005b00887f'),
      ('public.cerrar_solicitud_de_borrado(uuid,text)',     '7fd33eec9072c43bdc9b30e95e3e644f')
    ) t(funcion, cuerpo)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                    WHERE p.oid = to_regprocedure(v.funcion) AND p.prosecdef AND p.pronargdefaults = 0
                      AND md5(replace(p.prosrc, chr(13), '')) = v.cuerpo AND p.proconfig @> ARRAY['search_path=""']
                      -- El mismo dueno que la de vaciar, que nadie mas puede llamar.
                      AND p.proowner = (SELECT q.proowner FROM pg_catalog.pg_proc q
                                         WHERE q.oid = 'redes_privadas.vaciar_conversacion(text,uuid,timestamptz)'::regprocedure)) THEN
      RAISE EXCEPTION '%: no quedo como se esperaba', v.funcion;
    END IF;
    FOREACH v_rol IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
      IF has_function_privilege(v_rol, v.funcion, 'EXECUTE') <> (v_rol = 'service_role') THEN
        RAISE EXCEPTION '%: permisos inesperados para %', v.funcion, v_rol;
      END IF;
    END LOOP;
  END LOOP;
END
$verify$;

NOTIFY pgrst, 'reload schema';
