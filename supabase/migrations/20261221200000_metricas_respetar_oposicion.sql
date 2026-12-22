-- Metricas de comportamiento (esquema metricas_privadas): respetar la lista de
-- oposicion antes de encenderlas. La captura y el panel siguen apagados y esta
-- migracion no los enciende.
--
-- POR QUE. El aviso de privacidad da un canal para oponerse, y quien opera
-- anota esas cuentas en actividad_panel_privada.interacciones_exclusiones
-- (20261216090000). Las estadisticas del panel ya la respetan. Las metricas de
-- comportamiento (20261202120000) son anteriores a esa lista y no la miran.
--
-- QUE HACE.
--   1. externa() deja fuera a quien esta en la lista. De ella cuelga todo: la
--      sesion, las senales, el contexto del chat, los disparadores de mensajes,
--      favoritos y ventas, el origen del alta y los conteos de los reportes.
--      Dos celdas del reporte de administracion quedan aparte: activos por
--      accion y visitas autenticadas salen de metricas_semanales_externas().
--      Son conteos del dominio, no de esta captura, y ahi solo se descuentan
--      las cuentas internas, igual que en el resto del panel.
--   2. purgar(), que corre cada hora, borra tambien lo ya guardado de esas
--      cuentas, como compradoras y como vendedoras, con los reportes que
--      hubieran abierto, y las saca del piloto. Si siguieran en el, su panel
--      daria sus ventas como un cero medido.
--   3. Un alta o una baja en la lista anula los reportes semanales ya abiertos,
--      con la misma funcion y la misma regla que public.cuentas_internas.
--   4. La fila de configuracion no se puede borrar. Los disparadores preguntan
--      IF NOT (SELECT captura ...): sin fila eso es NULL, no entra al IF y la
--      captura queda ENCENDIDA. Se apaga con UPDATE, nunca con DELETE.
--   5. Indice de messages.metricas_respuesta_a: llave foranea a la misma tabla,
--      sin indice, asi que cada mensaje borrado recorre messages entera. Es
--      parcial y la columna se guarda en NULL: no ocupa ni frena los envios.
--
-- PARA ATENDER UNA OPOSICION, las dos sentencias en la misma transaccion:
--   INSERT INTO actividad_panel_privada.interacciones_exclusiones(usuario_id) VALUES ('<uuid>');
--   SELECT metricas_privadas.purgar();
-- Sin dejarla abierta: hasta el COMMIT esperan los mensajes de los chats donde
-- esa cuenta tenia una consulta medida.
--
-- REQUIERE 20261202120000 y 20261216090000: sin alguna, falla entera y no cambia
-- nada. Tambien 20261214004000, y eso NO lo detecta: sin ella entra igual, pero
-- cada cambio en la lista correria un UPDATE sin WHERE, que PostgREST rechaza.
-- COMO SE APLICA. Con scripts/apply-migration.mjs, que la envuelve con su fila
-- del ledger en una sola transaccion (aqui no hay BEGIN ni COMMIT). Se puede
-- repetir. No cambia tipos generados.
-- Reversion: docs/rollback/20261221200000_metricas_respetar_oposicion_rollback.sql.

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION metricas_privadas.externa(p_actor uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT p_actor IS NOT NULL
    AND EXISTS(SELECT 1 FROM auth.users u JOIN public.profiles p ON p.id=u.id
      WHERE u.id=p_actor AND NOT p.is_hidden AND (u.email_confirmed_at IS NOT NULL OR u.phone_confirmed_at IS NOT NULL))
    AND NOT EXISTS(SELECT 1 FROM public.cuentas_internas c WHERE c.user_id=p_actor)
    AND NOT EXISTS(SELECT 1 FROM actividad_panel_privada.interacciones_exclusiones e WHERE e.usuario_id=p_actor);
$$;

CREATE OR REPLACE FUNCTION metricas_privadas.purgar() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE cutoff timestamptz:=now()-interval '1080 hours'; BEGIN
  -- Quien se opuso: todo lo suyo, sin esperar al plazo. Va antes del UPDATE de
  -- messages para que el enlace a sus contextos se suelte en esta misma pasada, y
  -- los contextos antes que los hechos, en el orden en que los toma mensaje().
  DELETE FROM metricas_privadas.piloto_vendedores p USING actividad_panel_privada.interacciones_exclusiones e WHERE p.vendedor_id=e.usuario_id;
  DELETE FROM metricas_privadas.origen_altas o USING actividad_panel_privada.interacciones_exclusiones e WHERE o.usuario_id=e.usuario_id;
  DELETE FROM metricas_privadas.publicaciones_cerradas r USING actividad_panel_privada.interacciones_exclusiones e WHERE r.ambito=e.usuario_id::text;
  DELETE FROM metricas_privadas.contextos c USING actividad_panel_privada.interacciones_exclusiones e WHERE e.usuario_id IN(c.comprador,c.vendedor);
  DELETE FROM metricas_privadas.hechos h USING actividad_panel_privada.interacciones_exclusiones e WHERE e.usuario_id IN(h.actor,h.vendedor_id);
  DELETE FROM metricas_privadas.episodios x USING actividad_panel_privada.interacciones_exclusiones e WHERE e.usuario_id IN(x.actor,x.vendedor_id);
  DELETE FROM metricas_privadas.senales s USING actividad_panel_privada.interacciones_exclusiones e WHERE e.usuario_id IN(s.actor,s.vendedor_id);
  DELETE FROM metricas_privadas.sesiones s USING actividad_panel_privada.interacciones_exclusiones e WHERE s.actor=e.usuario_id;

  DELETE FROM metricas_privadas.origen_altas WHERE registrada_en<=cutoff;
  DELETE FROM metricas_privadas.tokens_origen WHERE vence_en<=now();
  DELETE FROM metricas_privadas.hechos WHERE ocurrio_en<=cutoff;
  DELETE FROM metricas_privadas.episodios WHERE inicio<=cutoff;
  DELETE FROM metricas_privadas.contextos WHERE creada_en<=cutoff;
  UPDATE public.messages m SET metricas_contexto_id=NULL,metricas_respuesta_a=NULL WHERE m.metricas_contexto_id IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM metricas_privadas.contextos c WHERE c.id=m.metricas_contexto_id);
  DELETE FROM metricas_privadas.senales WHERE recibida_en<=cutoff;
  -- Sessions are retained only while referenced by retained visual signals.
  DELETE FROM metricas_privadas.sesiones s WHERE vence_en<=now() AND NOT EXISTS(SELECT 1 FROM metricas_privadas.senales se WHERE se.sesion_id=s.id);
  DELETE FROM metricas_privadas.cobertura WHERE dia<(now() AT TIME ZONE 'America/Mexico_City')::date-45;
  DELETE FROM metricas_privadas.salud WHERE dia<(now() AT TIME ZONE 'America/Mexico_City')::date-45;
  DELETE FROM metricas_privadas.auditoria WHERE fecha<=cutoff;
  DELETE FROM metricas_privadas.publicaciones_cerradas WHERE semana+interval '168 hours'<=cutoff;
  RETURN jsonb_build_object('purga_hasta',cutoff);
END $$;

DROP TRIGGER IF EXISTS metricas_oposicion ON actividad_panel_privada.interacciones_exclusiones;
CREATE TRIGGER metricas_oposicion AFTER INSERT OR UPDATE OR DELETE ON actividad_panel_privada.interacciones_exclusiones
  FOR EACH ROW EXECUTE FUNCTION metricas_privadas.revocar_publicaciones();

CREATE OR REPLACE FUNCTION metricas_privadas.proteger_configuracion() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$ BEGIN
  RAISE EXCEPTION 'metricas_privadas.configuracion no se vacia: sin su fila la captura queda encendida. Para apagar: UPDATE metricas_privadas.configuracion SET captura=false, panel=false WHERE id'
    USING ERRCODE='55000';
END $$;
DROP TRIGGER IF EXISTS metricas_configuracion_fija ON metricas_privadas.configuracion;
CREATE TRIGGER metricas_configuracion_fija BEFORE DELETE OR TRUNCATE ON metricas_privadas.configuracion
  FOR EACH STATEMENT EXECUTE FUNCTION metricas_privadas.proteger_configuracion();

-- CREATE OR REPLACE conserva los permisos; se repiten para que el archivo se
-- baste solo y para la funcion nueva.
REVOKE ALL ON FUNCTION metricas_privadas.externa(uuid), metricas_privadas.purgar(),
  metricas_privadas.proteger_configuracion() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION metricas_privadas.externa(uuid), metricas_privadas.purgar(),
  metricas_privadas.proteger_configuracion() TO service_role;

CREATE INDEX IF NOT EXISTS metricas_messages_respuesta_a ON public.messages(metricas_respuesta_a)
  WHERE metricas_respuesta_a IS NOT NULL;
