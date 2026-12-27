-- Borrar en las bandejas de WhatsApp, Instagram y Messenger: un mensaje, una conversacion, o una cuenta con todo lo suyo.
--
-- Lo pide la tienda con su sesion, y solo en lo suyo:
--
--   borrar_mensaje_de_red        deja la misma huella que si lo borra quien lo escribio: el hueco sigue, sin texto.
--   borrar_conversacion_de_red   borra sus mensajes y la vacia. La fila se queda con una marca, borrada_hasta: Meta repite un
--                                aviso hasta 7 dias en WhatsApp y 36 horas en Instagram, y con ella lo borrado no regresa. Lo
--                                que la persona escriba despues la abre otra vez, y si llego con la pregunta abierta se queda.
--   quitar_mi_red                borra una cuenta que conecto ella, con sus conversaciones. Queda libre en ese momento. Una en
--                                pausa no: la pausa la quita el equipo.
--
-- Cuando una persona le pide al equipo que se borre lo que le escribio a una tienda, el equipo hace una sola llamada:
-- redes_privadas.vaciar_conversacion, la misma que por dentro usa la tienda. Los pasos, en las dos guias de las bandejas.
--
-- Y en la madrugada, por tandas, la tarea limpiar-mis-redes:
--
--   * lo que se guardo de quien pidio en Meta que se borre lo suyo, hasta que se desconecto. Su solicitud queda terminada y
--     sin decir de quien era. La de quien no se encontro sigue abierta, para el equipo;
--   * las cuentas que su tienda desconecto hace mas de 30 dias: hasta entonces estan apartadas;
--   * las conversaciones vacias de hace mas de 8, que solo dicen de quien eran;
--   * los intentos de conexion y las llaves tiradas de hace mas de 30.
--
-- Ni quitar_mi_red ni la tarea borran una cuenta que conecto el equipo. Y la que el equipo puso en pausa la tarea la vacia, pero
-- la deja, sin su nombre: si se fuera, al conectarla otra vez naceria activa, y la pausa la quita quien la puso.
--
-- LOS AVISOS GUARDADOS. De WhatsApp se guarda hasta 7 dias lo que mando Meta, con nombre, numero y texto. Al quitar un numero,
-- redes_privadas.vaciar_avisos vacia los suyos: si lo quita su tienda, el equipo en su panel, la tarea de la madrugada o la
-- baja de la cuenta. Si solo se borra una parte, los de esa parte. De Instagram y Messenger solo se guarda la huella.
--
-- Para eso cambian por dentro once funciones, con la misma firma y los mismos permisos. De paso:
--
--   * contestar desde el telefono deja leida la conversacion, si fue despues de lo ultimo que escribio la persona;
--   * un WhatsApp no guarda lo de antes de que su tienda lo conectara, como Instagram y Messenger desde 20261228001000;
--   * desconectar otra vez una cuenta no mueve la fecha de la que se cuentan los 30 dias;
--   * eliminar_canal_meta y eliminar_canal_whatsapp, las del panel, no quitan la que su tienda conecto y no ha desconectado.
--     El panel ya lo impedia; ahora tambien la base.
--
-- APLICARLA NO BORRA NADA. Los DELETE van dentro de funciones: corren cuando alguien borra lo suyo, o en la madrugada.
--
-- ORDEN CON LA WEB: ninguno. La de antes no usa nada de esto; la nueva sin esto no ensena las opciones de borrar. Pero sus
-- paginas publicas y las guias cuentan lo que pasa con esto puesto: conviene aplicarla antes.
-- Va despues de 20261231000600, que ya cambio el webhook de WhatsApp, y necesita pg_cron. Si alguna de las once no es la que se
-- reviso, se detiene sin cambiar nada. Con esta puesta, las migraciones anteriores que definen alguna de ellas ya no se repiten.
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede aplicar dos veces.
-- Reversion: docs/rollback/20261231001100_borrar_en_las_redes_rollback.sql. Va antes que las de aquellas.
-- Pruebas: scripts/test-borrar-en-las-redes-sql.ts y scripts/test-borrar-avisos-de-whatsapp-sql.ts.

SET LOCAL lock_timeout = '5s';

-- Las once tienen que ser las que se revisaron, o ya las de aqui. Sin contar los finales de linea.
DO $freno$
DECLARE
  v     RECORD;
  v_md5 TEXT;
BEGIN
  -- Con cortada_at: su primera version no la tenia, y sin ella no se sabe hasta donde borrar.
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute
                  WHERE attrelid = to_regclass('redes_privadas.solicitudes_de_borrado') AND attname = 'cortada_at') THEN
    RAISE EXCEPTION 'Falta 20261229000300_avisos_de_meta.';
  END IF;
  -- Sin la tarea, una cuenta desconectada se quedaria apartada para siempre.
  IF to_regclass('cron.job') IS NULL OR to_regprocedure('cron.schedule(text,text,text)') IS NULL THEN
    RAISE EXCEPTION 'Falta pg_cron: sin el nadie limpia lo que ya no debe estar.';
  END IF;
  FOR v IN SELECT * FROM (VALUES
      ('public.whatsapp_unir_conversaciones(uuid,uuid)',                 'e2a310155b1d00585b6b7771ddf5a03a', 'f29cae17fc4bd787796790da27b6db33'),
      ('public.whatsapp_ingerir_mensaje(uuid,uuid,jsonb,jsonb,boolean)', '0c74aed278c3f73b4667ecb5c291cae1', '225f52679f7fe28d77b2f6ecea8cacdc'),
      ('public.ingerir_webhook_whatsapp(text,text)',                     '58f80accb3c8714025471ead2a1ad0dd', 'd5d188ded0c6f9d53fe0e6300d17e6d4'),
      ('public.meta_anotar_saliente(uuid,text,text,text,timestamptz)',   'cfc90e3fc8cda6b3b626cbc54013bf1c', '983d29aa4778bca5bcc7b952a1c14b8d'),
      ('public.meta_ingerir_evento(text,text,jsonb)',                    'd6fbc5cfb56ee1174b2f294d8d7d8132', '035acc34b44496899d0752e21a2b6f12'),
      ('public.guardar_perfil_conversacion_meta(uuid,text,text)',        'b3d032c3e0fd9e6a8b705316645d02be', '21139780949ddc82b32423566854ac20'),
      ('public.terminar_conexion_de_red(uuid,text,text)',                'b69f90b22b23df9db31c3d66b6eb9d8c', '01019118f98b34985de0de88a3f7679b'),
      ('public.desconectar_mi_red(text,uuid)',                           '75b6f0a2f55419825d558d015038643b', 'db7d374133f5f7a9e858d0ce4ad030a0'),
      ('public.eliminar_canal_meta(uuid)',                               'f48cbf3dc4a96ee37b1eb72096815ab7', '9d81d714b15fa4a94888e396bed19688'),
      ('public.eliminar_canal_whatsapp(uuid)',                           'ba3095c9f3bdce09a03d82ee043b834a', '5d16efa87ab69883bc6de99c8f6339e9'),
      ('public.delete_user_data(uuid)',                                  '49d4b3a6877eec55dbda3421277a56db', 'c781d3c2d1be96fb91e03a1f4947813e')
    ) t(funcion, vigente, nueva)
  LOOP
    v_md5 := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure(v.funcion));
    IF v_md5 IS DISTINCT FROM v.vigente AND v_md5 IS DISTINCT FROM v.nueva THEN
      RAISE EXCEPTION 'redes: el cuerpo vivo de % no es el revisado (md5 %). No se aplica nada.', v.funcion, coalesce(v_md5, 'no esta');
    END IF;
  END LOOP;
END
$freno$;

ALTER TABLE public.conversaciones_whatsapp ADD COLUMN IF NOT EXISTS borrada_hasta TIMESTAMPTZ;
ALTER TABLE public.conversaciones_meta     ADD COLUMN IF NOT EXISTS borrada_hasta TIMESTAMPTZ;
ALTER TABLE public.canales_whatsapp        ADD COLUMN IF NOT EXISTS conectada_at  TIMESTAMPTZ;

COMMENT ON COLUMN public.conversaciones_whatsapp.borrada_hasta IS
  'La hora de lo ultimo que borro la tienda: nada de esa hora para atras vuelve a entrar. Con ella y sin ultimo_mensaje_at, la conversacion esta vacia.';
COMMENT ON COLUMN public.conversaciones_meta.borrada_hasta IS
  'La hora de lo ultimo que borro la tienda: nada de esa hora para atras vuelve a entrar. Con ella y sin ultimo_mensaje_at, la conversacion esta vacia.';
COMMENT ON COLUMN public.canales_whatsapp.conectada_at IS
  'Desde cuando es de la tienda que lo conecto: lo de antes no se guarda. Se mueve si lo suelta y lo vuelve a conectar. Sin fecha en lo que conecto el equipo.';

-- ---------------------------------------------------------------------------
-- 1. Borrar por dentro. Las cuatro corren con el candado de los avisos puesto: ni uno que llegue a la vez, ni el cierre de un
--    envio, se cruzan con lo que se borra.
-- ---------------------------------------------------------------------------

-- Vacia los avisos guardados de un WhatsApp hasta esa hora; con p_nombran, solo los que nombran a esa persona. Se vacian y no
-- se borran: por su huella, uno que Meta repita no vuelve a entrar. El que trae tambien el numero de otra tienda se vacia
-- entero, como en ingerir_webhook_whatsapp: lo que ella ya guardo no se toca. De una cuenta de Meta no hay ninguno.
CREATE OR REPLACE FUNCTION redes_privadas.vaciar_avisos(p_canal_id UUID, p_hasta TIMESTAMPTZ DEFAULT 'infinity', p_nombran TEXT[] DEFAULT NULL)
RETURNS INTEGER LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_vaciados INTEGER;
BEGIN
  UPDATE public.eventos_webhook_whatsapp e SET cuerpo = public.whatsapp_aviso_recortado(e.cuerpo)
    FROM public.canales_whatsapp c
   WHERE c.id = p_canal_id AND e.recibido_at <= p_hasta AND NOT e.cuerpo ? 'redactado'
     AND e.cuerpo @> jsonb_build_object('entry', jsonb_build_array(jsonb_build_object('changes', jsonb_build_array(
                       jsonb_build_object('value', jsonb_build_object('metadata', jsonb_build_object('phone_number_id', c.phone_number_id)))))))
     AND (p_nombran IS NULL OR EXISTS (SELECT 1 FROM unnest(p_nombran) AS t(quien) WHERE strpos(e.cuerpo::text, quien) > 0));
  GET DIAGNOSTICS v_vaciados = ROW_COUNT;
  RETURN v_vaciados;
END;
$$;

-- Borra los mensajes hasta esa hora; sin hora, todos. Si despues hay mas, la lista se vuelve a contar con eso. El equipo la
-- llama a mano: por eso toma ella el candado, sigue a la conversacion con la que se junto y se queja si no la encuentra.
CREATE OR REPLACE FUNCTION redes_privadas.vaciar_conversacion(p_red TEXT, p_conversacion_id UUID, p_hasta TIMESTAMPTZ DEFAULT 'infinity')
RETURNS VOID LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_conv      RECORD;
  v_ultimo    TIMESTAMPTZ;
  v_recibidos TIMESTAMPTZ[];
  v_quedan    RECORD;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(CASE p_red WHEN 'whatsapp' THEN 'whatsapp:webhook' ELSE 'meta:webhook' END));

  -- La conversacion antes que sus mensajes: si la tienda esta contestando, se espera y esa respuesta tambien se va.
  IF p_red = 'whatsapp' THEN
    SELECT id, canal_id, wa_id, bsuid INTO v_conv FROM public.conversaciones_whatsapp
     WHERE id = (SELECT coalesce(unida_a, id) FROM public.conversaciones_whatsapp WHERE id = p_conversacion_id) FOR UPDATE;
  ELSE
    SELECT id INTO v_conv FROM public.conversaciones_meta WHERE id = p_conversacion_id AND plataforma = p_red FOR UPDATE;
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION E'No hay una conversaci\u00f3n de % con ese id: no se borr\u00f3 nada.', p_red USING ERRCODE = 'P0002';
  END IF;

  -- created_at se mueve porque la limpieza de los 180 dias se lleva las que no tienen mensajes: una vieja se iria esta misma
  -- noche, con su marca.
  IF p_red = 'whatsapp' THEN
    WITH borrados AS (
      DELETE FROM public.mensajes_whatsapp WHERE conversacion_id = v_conv.id AND marca_tiempo <= p_hasta
      RETURNING marca_tiempo, created_at
    )
    SELECT max(marca_tiempo), array_agg(DISTINCT created_at) INTO v_ultimo, v_recibidos FROM borrados;

    SELECT count(*) > 0 AS hay, min(created_at) AS desde, count(*) FILTER (WHERE direccion = 'entrante') AS entrantes,
           max(marca_tiempo) FILTER (WHERE direccion = 'entrante') AS ultimo_entrante
      INTO v_quedan FROM public.mensajes_whatsapp WHERE conversacion_id = v_conv.id;

    -- El aviso que trajo un mensaje entro en su misma transaccion: tiene su misma hora. Los de entregado y leido no traen
    -- texto, pero si el numero: se van los de antes de lo que se queda. Diez digitos, porque un celular de Mexico llega con
    -- 521 o con 52.
    UPDATE public.eventos_webhook_whatsapp SET cuerpo = public.whatsapp_aviso_recortado(cuerpo)
     WHERE recibido_at = ANY (v_recibidos) AND NOT cuerpo ? 'redactado';
    PERFORM redes_privadas.vaciar_avisos(v_conv.canal_id, coalesce(v_quedan.desde - interval '1 microsecond', 'infinity'),
                                         ARRAY[right(v_conv.wa_id, 10), v_conv.bsuid]);

    UPDATE public.conversaciones_whatsapp
       SET borrada_hasta        = coalesce(GREATEST(borrada_hasta, v_ultimo), now()),
           nombre_perfil        = CASE WHEN v_quedan.hay THEN nombre_perfil END,
           usuario_perfil       = CASE WHEN v_quedan.hay THEN usuario_perfil END,
           ultimo_mensaje_texto = NULL, ultimo_mensaje_at = NULL,
           ultimo_entrante_at   = v_quedan.ultimo_entrante,
           no_leidos            = LEAST(no_leidos, v_quedan.entrantes),
           created_at           = CASE WHEN v_quedan.hay THEN created_at ELSE now() END,
           updated_at           = now()
     WHERE id = v_conv.id;
    PERFORM public.whatsapp_refrescar_conversacion(v_conv.id);
  ELSE
    WITH borrados AS (
      DELETE FROM public.mensajes_meta WHERE conversacion_id = v_conv.id AND marca_tiempo <= p_hasta
      RETURNING marca_tiempo
    )
    SELECT max(marca_tiempo) INTO v_ultimo FROM borrados;

    SELECT count(*) > 0 AS hay, count(*) FILTER (WHERE direccion = 'entrante') AS entrantes,
           max(marca_tiempo) FILTER (WHERE direccion = 'entrante') AS ultimo_entrante
      INTO v_quedan FROM public.mensajes_meta WHERE conversacion_id = v_conv.id;
    -- perfil_consultado_at con fecha: de una vacia no se vuelve a pedir el nombre.
    UPDATE public.conversaciones_meta
       SET borrada_hasta        = coalesce(GREATEST(borrada_hasta, v_ultimo), now()),
           nombre_perfil        = CASE WHEN v_quedan.hay THEN nombre_perfil END,
           usuario_perfil       = CASE WHEN v_quedan.hay THEN usuario_perfil END,
           perfil_consultado_at = CASE WHEN v_quedan.hay THEN perfil_consultado_at ELSE now() END,
           ultimo_mensaje_texto = NULL, ultimo_mensaje_at = NULL,
           ultimo_entrante_at   = v_quedan.ultimo_entrante,
           no_leidos            = LEAST(no_leidos, v_quedan.entrantes),
           entregado_hasta      = CASE WHEN v_quedan.hay THEN entregado_hasta END,
           leido_hasta          = CASE WHEN v_quedan.hay THEN leido_hasta END,
           created_at           = CASE WHEN v_quedan.hay THEN created_at ELSE now() END,
           updated_at           = now()
     WHERE id = v_conv.id;
    PERFORM public.meta_refrescar_conversacion(v_conv.id);
  END IF;
END;
$$;

-- Borra una cuenta: primero sus avisos y sus conversaciones, hasta p_tope (NULL: todas), y cuando ya no queda ninguna, ella y
-- sus llaves. La que esta en pausa se queda, sin su nombre: si se fuera, al conectarla otra vez naceria activa. Se queda tambien
-- sin conexion_at, que es como se sabe que ya se vacio. Contesta cuantas mas caben en la tanda.
CREATE OR REPLACE FUNCTION redes_privadas.quitar_canal(p_red TEXT, p_canal_id UUID, p_tope INTEGER)
RETURNS INTEGER LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_borradas INTEGER;
BEGIN
  IF p_red = 'whatsapp' THEN
    PERFORM redes_privadas.vaciar_avisos(p_canal_id);
    DELETE FROM public.conversaciones_whatsapp
     WHERE id IN (SELECT id FROM public.conversaciones_whatsapp WHERE canal_id = p_canal_id LIMIT p_tope);
    GET DIAGNOSTICS v_borradas = ROW_COUNT;
    DELETE FROM public.canales_whatsapp
     WHERE id = p_canal_id AND estado <> 'pausado'
       AND NOT EXISTS (SELECT 1 FROM public.conversaciones_whatsapp WHERE canal_id = p_canal_id);
    UPDATE public.canales_whatsapp SET numero_mostrado = NULL, conexion_at = NULL, updated_at = now()
     WHERE id = p_canal_id AND NOT EXISTS (SELECT 1 FROM public.conversaciones_whatsapp WHERE canal_id = p_canal_id);
  ELSE
    DELETE FROM public.conversaciones_meta
     WHERE id IN (SELECT id FROM public.conversaciones_meta WHERE canal_id = p_canal_id LIMIT p_tope);
    GET DIAGNOSTICS v_borradas = ROW_COUNT;
    DELETE FROM public.canales_meta
     WHERE id = p_canal_id AND estado <> 'pausado'
       AND NOT EXISTS (SELECT 1 FROM public.conversaciones_meta WHERE canal_id = p_canal_id);
    UPDATE public.canales_meta SET nombre_mostrado = NULL, conexion_at = NULL, updated_at = now()
     WHERE id = p_canal_id AND NOT EXISTS (SELECT 1 FROM public.conversaciones_meta WHERE canal_id = p_canal_id);
  END IF;
  RETURN p_tope - v_borradas;
END;
$$;

-- ---------------------------------------------------------------------------
-- 2. Lo que pide la tienda. Tambien con la cuenta suspendida: borrar lo de alguien no se le niega a nadie. false: no hay nada
--    suyo con esos datos, y no se dice mas.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.borrar_mensaje_de_red(p_red TEXT, p_mensaje_id UUID)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_msg RECORD;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION E'Necesitas iniciar sesi\u00f3n.' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(CASE p_red WHEN 'whatsapp' THEN 'whatsapp:webhook' ELSE 'meta:webhook' END));

  IF p_red = 'whatsapp' THEN
    SELECT conversacion_id, estado, created_at, eliminado_at IS NOT NULL AS borrado INTO v_msg
      FROM public.mensajes_whatsapp WHERE id = p_mensaje_id AND negocio_id = v_uid FOR UPDATE;
  ELSE
    SELECT m.conversacion_id, m.estado, m.created_at, m.tipo = 'deleted' AS borrado INTO v_msg
      FROM public.mensajes_meta m JOIN public.conversaciones_meta c ON c.id = m.conversacion_id
     WHERE m.id = p_mensaje_id AND m.negocio_id = v_uid AND c.plataforma = p_red FOR UPDATE OF m;
  END IF;
  IF NOT FOUND THEN
    RETURN false;
  ELSIF v_msg.borrado THEN
    RETURN true;
  ELSIF v_msg.estado = 'pendiente' AND v_msg.created_at > now() - interval '2 minutes' THEN
    -- Todavia no se sabe si salio. Pasado ese rato ya nadie lo va a cerrar.
    RAISE EXCEPTION E'Ese mensaje se est\u00e1 enviando. Espera un momento.' USING ERRCODE = '55000';
  END IF;

  IF p_red = 'whatsapp' THEN
    -- El aviso que lo trajo tiene su misma hora.
    UPDATE public.eventos_webhook_whatsapp SET cuerpo = public.whatsapp_aviso_recortado(cuerpo)
     WHERE recibido_at = v_msg.created_at AND NOT cuerpo ? 'redactado';
    -- El que nunca se confirmo se da por no enviado: lo que WhatsApp diga tarde de el no lo pone en la lista. En las otras
    -- dos sigue pendiente, para que su aviso lo encuentre y no entre como otro mensaje.
    UPDATE public.mensajes_whatsapp
       SET tipo = 'unknown', texto = NULL, eliminado_at = now(), estado = CASE estado WHEN 'pendiente' THEN 'fallido' ELSE estado END
     WHERE id = p_mensaje_id;
    PERFORM public.whatsapp_refrescar_conversacion(v_msg.conversacion_id);
  ELSE
    UPDATE public.mensajes_meta SET tipo = 'deleted', texto = NULL WHERE id = p_mensaje_id;
    PERFORM public.meta_refrescar_conversacion(v_msg.conversacion_id);
  END IF;
  RETURN true;
END;
$$;

-- p_hasta: la hora de lo ultimo que la tienda tenia a la vista. Lo que la persona escribio despues se queda: pudo llegar con la
-- pregunta abierta, y nadie lo ha visto.
CREATE OR REPLACE FUNCTION public.borrar_conversacion_de_red(p_red TEXT, p_conversacion_id UUID, p_hasta TIMESTAMPTZ)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid   UUID := auth.uid();
  v_id    UUID;
  v_nuevo TIMESTAMPTZ;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION E'Necesitas iniciar sesi\u00f3n.' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(CASE p_red WHEN 'whatsapp' THEN 'whatsapp:webhook' ELSE 'meta:webhook' END));

  IF p_red = 'whatsapp' THEN
    -- Si se junto con otra de la misma persona, la que quedo.
    SELECT coalesce(unida_a, id) INTO v_id FROM public.conversaciones_whatsapp WHERE id = p_conversacion_id AND negocio_id = v_uid;
    SELECT min(marca_tiempo) INTO v_nuevo FROM public.mensajes_whatsapp
     WHERE conversacion_id = v_id AND direccion = 'entrante' AND marca_tiempo > p_hasta;
  ELSE
    SELECT id INTO v_id FROM public.conversaciones_meta WHERE id = p_conversacion_id AND negocio_id = v_uid AND plataforma = p_red;
    SELECT min(marca_tiempo) INTO v_nuevo FROM public.mensajes_meta
     WHERE conversacion_id = v_id AND direccion = 'entrante' AND marca_tiempo > p_hasta;
  END IF;
  IF v_id IS NULL THEN
    RETURN false;
  END IF;
  -- Sin nada nuevo de ella se va todo: tambien lo que la tienda mando despues, o quiso mandar y no salio.
  PERFORM redes_privadas.vaciar_conversacion(p_red, v_id, coalesce(v_nuevo - interval '1 microsecond', 'infinity'));
  RETURN true;
END;
$$;

-- Conectada o ya desconectada. Que Meta deje de avisar se lo pide antes la web. Con mas tiempo que las demas: puede llevarse
-- meses de mensajes (PostgREST aplica el statement_timeout de la funcion a toda la transaccion).
CREATE OR REPLACE FUNCTION public.quitar_mi_red(p_red TEXT, p_canal_id UUID)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET statement_timeout = '30s' AS $$
DECLARE
  v_uid    UUID := auth.uid();
  v_estado TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION E'Necesitas iniciar sesi\u00f3n.' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(CASE p_red WHEN 'whatsapp' THEN 'whatsapp:webhook' ELSE 'meta:webhook' END));

  IF p_red = 'whatsapp' THEN
    SELECT estado INTO v_estado FROM public.canales_whatsapp
      WHERE id = p_canal_id AND negocio_id = v_uid AND origen = 'vendedor' FOR UPDATE;
  ELSE
    SELECT estado INTO v_estado FROM public.canales_meta
      WHERE id = p_canal_id AND negocio_id = v_uid AND origen = 'vendedor' AND plataforma = p_red FOR UPDATE;
  END IF;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  -- Quitarla y conectarla otra vez la dejaria activa: la pausa la quita quien la puso.
  IF v_estado = 'pausado' THEN
    RAISE EXCEPTION E'El equipo de VICINO puso esta cuenta en pausa. Para quitarla, escr\u00edbenos.' USING ERRCODE = '55000';
  END IF;
  PERFORM redes_privadas.quitar_canal(p_red, p_canal_id, NULL);
  RETURN true;
END;
$$;

-- ---------------------------------------------------------------------------
-- 3. La limpieza de la madrugada. Por tandas de p_tope conversaciones: los avisos esperan a que acabe cada una.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION redes_privadas.limpiar_mis_redes(p_tope INTEGER DEFAULT 500)
RETURNS VOID LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_tope      INTEGER := p_tope;
  v_solicitud RECORD;
  v_hasta     TIMESTAMPTZ;
  v_cuenta    RECORD;
  v_conv_id   UUID;
BEGIN
  -- Nadie mas toma los dos candados. Volver a conectar un WhatsApp no toma ninguno: por eso se apartan antes los sueltos.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('whatsapp:webhook'));
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('meta:webhook'));
  PERFORM 1 FROM public.canales_whatsapp WHERE origen = 'vendedor' AND conexion = 'desconectada' ORDER BY id FOR UPDATE;

  -- La que no se encontro sigue abierta: la termina el equipo, y para buscar su cuenta necesita saber de quien es.
  FOR v_solicitud IN
    SELECT codigo, usuario_meta_id, firmada_at, cortada_at FROM redes_privadas.solicitudes_de_borrado
     WHERE terminada_at IS NULL AND encontrada ORDER BY recibida_at
  LOOP
    -- El minuto y el orden de las llaves son los de retirar_lo_de, que dice por que.
    v_hasta := v_solicitud.firmada_at + interval '1 minute';
    -- Sus cuentas son las que tuvieron su llave al ultimo, hasta que lo pidio. La que nadie ha vuelto a conectar se va entera;
    -- de las demas, lo que se guardo hasta que se desconecto. O hasta que la conecto alguien mas, si el aviso llego despues.
    FOR v_cuenta IN
      SELECT c.red, c.id, c.conexion = 'desconectada' AND otra.desde IS NULL AS entera, LEAST(v_solicitud.cortada_at, otra.desde) AS hasta
        FROM (SELECT DISTINCT ON (l.canal) l.canal, l.usuario_meta_id
                FROM (SELECT coalesce(canal_whatsapp_id, canal_meta_id) AS canal, * FROM redes_privadas.llaves WHERE created_at <= v_hasta) l
               ORDER BY l.canal, l.estado = 'activa' DESC, l.retirada_por IS NOT DISTINCT FROM 'reemplazada', l.updated_at DESC) u
        JOIN (SELECT 'whatsapp' AS red, id, conexion FROM public.canales_whatsapp WHERE origen = 'vendedor'
              UNION ALL
              SELECT plataforma, id, conexion FROM public.canales_meta WHERE origen = 'vendedor') c ON c.id = u.canal
       CROSS JOIN LATERAL (SELECT min(created_at) AS desde FROM redes_privadas.llaves
                            WHERE coalesce(canal_whatsapp_id, canal_meta_id) = c.id AND created_at > v_hasta) otra
       WHERE u.usuario_meta_id = v_solicitud.usuario_meta_id
    LOOP
      IF v_cuenta.entera THEN
        v_tope := redes_privadas.quitar_canal(v_cuenta.red, v_cuenta.id, v_tope);
        CONTINUE;
      END IF;
      FOR v_conv_id IN
        SELECT c.id FROM public.conversaciones_whatsapp c
         WHERE c.canal_id = v_cuenta.id
           AND EXISTS (SELECT 1 FROM public.mensajes_whatsapp WHERE conversacion_id = c.id AND marca_tiempo <= v_cuenta.hasta)
        UNION ALL
        SELECT c.id FROM public.conversaciones_meta c
         WHERE c.canal_id = v_cuenta.id
           AND EXISTS (SELECT 1 FROM public.mensajes_meta WHERE conversacion_id = c.id AND marca_tiempo <= v_cuenta.hasta)
        LIMIT v_tope
      LOOP
        PERFORM redes_privadas.vaciar_conversacion(v_cuenta.red, v_conv_id, v_cuenta.hasta);
        v_tope := v_tope - 1;
      END LOOP;
      -- Y los avisos guardados hasta esa hora, si es un WhatsApp: los que no trajeron un mensaje tambien traen numeros.
      PERFORM redes_privadas.vaciar_avisos(v_cuenta.id, v_cuenta.hasta);
    END LOOP;
    -- Lo que no cupo sigue en la proxima tanda.
    EXIT WHEN v_tope <= 0;

    DELETE FROM redes_privadas.llaves
     WHERE usuario_meta_id = v_solicitud.usuario_meta_id AND estado = 'retirada' AND created_at <= v_hasta;
    -- Si lo volvio a pedir mientras tanto, sigue abierta con su fecha nueva.
    UPDATE redes_privadas.solicitudes_de_borrado SET terminada_at = now(), usuario_meta_id = NULL
     WHERE codigo = v_solicitud.codigo AND firmada_at = v_solicitud.firmada_at;
  END LOOP;

  -- La que ya se vacio en pausa no tiene fecha: no se vuelve a mirar hasta que el equipo se la quite, y entonces se va.
  FOR v_cuenta IN
    SELECT c.red, c.id
      FROM (SELECT 'whatsapp' AS red, id, estado, conexion_at FROM public.canales_whatsapp
             WHERE origen = 'vendedor' AND conexion = 'desconectada'
            UNION ALL
            SELECT plataforma, id, estado, conexion_at FROM public.canales_meta
             WHERE origen = 'vendedor' AND conexion = 'desconectada') c
     WHERE c.conexion_at < now() - interval '30 days' OR (c.conexion_at IS NULL AND c.estado <> 'pausado')
     ORDER BY c.conexion_at
  LOOP
    EXIT WHEN v_tope <= 0;
    v_tope := redes_privadas.quitar_canal(v_cuenta.red, v_cuenta.id, v_tope);
  END LOOP;

  -- Meta ya no puede repetir nada de ellas.
  DELETE FROM public.conversaciones_whatsapp WHERE id IN (
    SELECT id FROM public.conversaciones_whatsapp WHERE borrada_hasta < now() - interval '8 days' AND ultimo_mensaje_at IS NULL LIMIT p_tope);
  DELETE FROM public.conversaciones_meta WHERE id IN (
    SELECT id FROM public.conversaciones_meta WHERE borrada_hasta < now() - interval '8 days' AND ultimo_mensaje_at IS NULL LIMIT p_tope);

  DELETE FROM redes_privadas.intentos WHERE created_at < now() - interval '30 days';
  -- La ultima llave de una cuenta se queda: con ella se encuentra si quien la conecto pide que se borre lo suyo.
  DELETE FROM redes_privadas.llaves l
   WHERE l.estado = 'retirada' AND l.updated_at < now() - interval '30 days'
     AND (coalesce(l.canal_whatsapp_id, l.canal_meta_id) IS NULL OR EXISTS (
           SELECT 1 FROM redes_privadas.llaves o
            WHERE coalesce(o.canal_whatsapp_id, o.canal_meta_id) = coalesce(l.canal_whatsapp_id, l.canal_meta_id)
              AND (o.estado = 'activa' OR o.updated_at > l.updated_at)));
END;
$$;

-- ---------------------------------------------------------------------------
-- 4. Lo que llega de WhatsApp. Parten de 20261227000700, 20261227000800 y 20261231000600.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.whatsapp_unir_conversaciones(p_sobra UUID, p_queda UUID)
RETURNS VOID
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_sobra RECORD;
BEGIN
  -- La conversacion se toma antes que sus mensajes: si el negocio esta
  -- contestando en ella, se espera, y esa respuesta tambien pasa.
  SELECT * INTO v_sobra FROM public.conversaciones_whatsapp WHERE id = p_sobra FOR UPDATE;

  UPDATE public.conversaciones_whatsapp
     SET unida_a = p_queda, wa_id = NULL, bsuid = NULL, nombre_perfil = NULL, usuario_perfil = NULL,
         ultimo_mensaje_texto = NULL, ultimo_mensaje_at = NULL, ultimo_entrante_at = NULL,
         no_leidos = 0, borrada_hasta = NULL, updated_at = now()
   WHERE id = p_sobra OR unida_a = p_sobra;

  UPDATE public.mensajes_whatsapp SET conversacion_id = p_queda WHERE conversacion_id = p_sobra;

  UPDATE public.conversaciones_whatsapp
     SET nombre_perfil        = coalesce(nombre_perfil, v_sobra.nombre_perfil),
         usuario_perfil       = coalesce(usuario_perfil, v_sobra.usuario_perfil),
         ultimo_mensaje_texto = CASE WHEN v_sobra.ultimo_mensaje_at IS NULL OR ultimo_mensaje_at >= v_sobra.ultimo_mensaje_at
                                     THEN ultimo_mensaje_texto ELSE v_sobra.ultimo_mensaje_texto END,
         ultimo_mensaje_at    = GREATEST(ultimo_mensaje_at, v_sobra.ultimo_mensaje_at),
         ultimo_entrante_at   = GREATEST(ultimo_entrante_at, v_sobra.ultimo_entrante_at),
         no_leidos            = no_leidos + v_sobra.no_leidos,
         borrada_hasta        = GREATEST(borrada_hasta, v_sobra.borrada_hasta),
         updated_at           = now()
   WHERE id = p_queda;
END;
$$;

CREATE OR REPLACE FUNCTION public.whatsapp_ingerir_mensaje(
  p_canal_id   UUID,
  p_negocio_id UUID,
  p_msg        JSONB,
  p_contactos  JSONB,
  p_sale       BOOLEAN
)
RETURNS TEXT
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  c_numero    CONSTANT TEXT := '^[1-9][0-9]{6,15}$';
  c_bsuid     CONSTANT TEXT := '^[A-Z]{2}\.(?:ENT\.)?[A-Za-z0-9]{1,128}$';
  v_direccion TEXT        := CASE WHEN p_sale THEN 'saliente' ELSE 'entrante' END;
  v_edita     BOOLEAN     := coalesce(p_msg->>'type' = 'edit', false);
  v_retira    BOOLEAN     := coalesce(p_msg->>'type' = 'revoke', false);
  -- Una edicion o un retiro traen su propio id: el que cuenta es el del mensaje.
  v_wamid     TEXT        := CASE WHEN v_edita  THEN p_msg->'edit'->>'original_message_id'
                                  WHEN v_retira THEN p_msg->'revoke'->>'original_message_id'
                                  ELSE p_msg->>'id' END;
  v_dice      JSONB       := CASE WHEN v_edita THEN p_msg->'edit'->'message' ELSE p_msg END;
  v_tipo      TEXT        := coalesce(v_dice->>'type', 'unknown');
  v_texto     TEXT        := CASE WHEN NOT v_retira THEN public.whatsapp_texto_de_mensaje(v_dice) END;
  v_momento   TIMESTAMPTZ := public.whatsapp_momento(p_msg->>'timestamp');
  v_cambio    TEXT;
  v_ya        RECORD;
  v_de        TEXT;
  v_bsuid     TEXT;
  v_contacto  RECORD;
  v_conv_id   UUID;
  v_borrada   TIMESTAMPTZ;
BEGIN
  IF v_wamid IS NULL OR v_wamid !~ '^[A-Za-z0-9._+/=-]{10,200}$' THEN
    RETURN 'ignorados';
  END IF;

  IF v_tipo NOT IN ('text', 'image', 'audio', 'video', 'document', 'sticker', 'location',
                    'contacts', 'interactive', 'button', 'reaction', 'order', 'system',
                    'unsupported') THEN
    v_tipo := 'unknown';
  END IF;

  -- Una edicion que no se entiende no quita lo que se podia leer.
  IF v_edita AND (v_tipo IN ('unknown', 'unsupported') OR (v_tipo = 'text' AND coalesce(v_texto, '') = '')) THEN
    RETURN 'ignorados';
  END IF;

  SELECT id, conversacion_id, negocio_id, direccion, created_at, editado_at, eliminado_at
    INTO v_ya
    FROM public.mensajes_whatsapp
   WHERE wamid = v_wamid;

  IF v_ya.id IS NOT NULL THEN
    IF v_ya.direccion <> v_direccion OR v_ya.negocio_id <> p_negocio_id THEN
      RETURN 'ignorados';
    END IF;

    -- Lo que decia antes tampoco se queda en los avisos: ni en este, que lo repite o lo
    -- cambia, ni en el que trajo el mensaje, que entro en la misma transaccion que su fila.
    UPDATE public.eventos_webhook_whatsapp
       SET cuerpo = public.whatsapp_aviso_recortado(cuerpo)
     WHERE recibido_at IN (now(), CASE WHEN v_edita OR v_retira THEN v_ya.created_at END)
       AND NOT cuerpo ? 'redactado';

    IF v_edita OR v_retira THEN
      UPDATE public.mensajes_whatsapp
         SET tipo         = v_tipo,
             texto        = v_texto,
             editado_at   = CASE WHEN v_edita THEN v_momento ELSE editado_at END,
             eliminado_at = CASE WHEN v_retira THEN v_momento END
       WHERE id = v_ya.id
         AND eliminado_at IS NULL
         AND (v_retira OR editado_at IS NULL OR editado_at <= v_momento);
      IF NOT FOUND THEN
        RETURN 'ignorados';
      END IF;
      PERFORM public.whatsapp_refrescar_conversacion(v_ya.conversacion_id);
      RETURN CASE WHEN v_edita THEN 'editados' ELSE 'eliminados' END;
    END IF;

    -- El mismo mensaje en otro aviso. Si su edicion o su retiro llegaron antes, falta
    -- ponerle su hora; y el hueco de un retiro todavia no contaba como mensaje. Si es de lo
    -- que borro la tienda, sigue sin contar.
    UPDATE public.mensajes_whatsapp
       SET marca_tiempo = v_momento
     WHERE id = v_ya.id
       AND marca_tiempo > v_momento
       AND (editado_at IS NOT NULL OR eliminado_at IS NOT NULL)
       AND NOT EXISTS (SELECT 1 FROM public.conversaciones_whatsapp
                        WHERE id = v_ya.conversacion_id AND borrada_hasta >= v_momento);
    IF FOUND THEN
      PERFORM public.whatsapp_refrescar_conversacion(v_ya.conversacion_id,
        CASE WHEN NOT p_sale AND v_ya.editado_at IS NULL THEN v_momento END);
    END IF;
    RETURN NULL;
  END IF;

  v_cambio := CASE WHEN NOT p_sale AND v_tipo = 'system' THEN p_msg->'system'->>'type' END;

  IF v_cambio IN ('user_changed_number', 'user_changed_user_id') THEN
    v_conv_id := public.whatsapp_cambiar_identidad(p_canal_id, p_negocio_id, p_msg, v_momento);
    v_texto   := CASE v_cambio WHEN 'user_changed_number' THEN E'Cambi\u00f3 de n\u00famero.'
                               ELSE E'Actualiz\u00f3 su cuenta de WhatsApp.' END;
  ELSIF (p_sale AND p_msg->>'to' = p_msg->>'from') IS NOT TRUE THEN
    -- El cliente llega con su numero, con su identificador o con los dos. Lo que falte
    -- en el mensaje puede venir en su contacto.
    v_de    := substring(p_msg->>(CASE WHEN p_sale THEN 'to' ELSE 'from' END) FROM c_numero);
    v_bsuid := substring(p_msg->>(CASE WHEN p_sale THEN 'to_user_id' ELSE 'from_user_id' END) FROM c_bsuid);
    SELECT substring(c->>'wa_id' FROM c_numero)                             AS numero,
           substring(c->>'user_id' FROM c_bsuid)                            AS bsuid,
           NULLIF(btrim(left(c->'profile'->>'name', 128)), '')              AS nombre,
           substring(c->'profile'->>'username' FROM '^[A-Za-z0-9._]{3,35}$') AS usuario
      INTO v_contacto
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_contactos) = 'array' THEN p_contactos ELSE '[]' END) AS t(c)
     WHERE c->>'wa_id' = v_de OR c->>'user_id' = v_bsuid
     LIMIT 1;
    v_de := coalesce(v_de, v_contacto.numero);
    -- Un celular de Mexico es el mismo con el 1 o sin el (521 o 52): sigue en la
    -- conversacion que tenga con cualquiera de las dos formas.
    IF v_de ~ '^521?[0-9]{10}$' THEN
      v_de := coalesce((SELECT wa_id FROM public.conversaciones_whatsapp
                         WHERE canal_id = p_canal_id
                           AND wa_id IN ('52' || right(v_de, 10), '521' || right(v_de, 10))
                         ORDER BY (wa_id = v_de) DESC LIMIT 1), v_de);
    END IF;
    v_conv_id := public.whatsapp_conversacion_de(p_canal_id, p_negocio_id, v_de,
                                                 coalesce(v_bsuid, v_contacto.bsuid), v_momento);
  END IF;

  -- No se sabe con quien es, el negocio se escribio a si mismo, o cambio de datos
  -- alguien que nunca escribio.
  IF v_conv_id IS NULL THEN
    RETURN 'ignorados';
  END IF;

  -- Lo que la tienda borro no regresa, ni se queda en el aviso que lo repite. Una edicion
  -- trae su propia hora, hasta 15 minutos despues; lo que mando el negocio, la de WhatsApp.
  -- De un retiro solo queda el hueco, junto a lo borrado: por si su mensaje llega despues.
  SELECT borrada_hasta INTO v_borrada FROM public.conversaciones_whatsapp WHERE id = v_conv_id;
  IF v_retira THEN
    v_momento := LEAST(v_momento, v_borrada);
  ELSIF v_momento <= v_borrada + (CASE WHEN v_edita THEN interval '20 minutes' WHEN p_sale THEN interval '2 minutes'
                                       ELSE interval '0' END) THEN
    UPDATE public.eventos_webhook_whatsapp SET cuerpo = public.whatsapp_aviso_recortado(cuerpo)
     WHERE recibido_at = now() AND NOT cuerpo ? 'redactado';
    RETURN 'ignorados';
  END IF;

  INSERT INTO public.mensajes_whatsapp
    (conversacion_id, negocio_id, direccion, wamid, tipo, texto, estado, contexto_wamid, marca_tiempo,
     editado_at, eliminado_at)
  VALUES
    (v_conv_id, p_negocio_id, v_direccion, v_wamid, v_tipo, v_texto,
     CASE WHEN p_sale THEN 'enviado' ELSE 'recibido' END, left(v_dice->'context'->>'id', 200), v_momento,
     CASE WHEN v_edita THEN v_momento END, CASE WHEN v_retira THEN v_momento END);

  -- Un cambio de numero o de identificador se anota en la conversacion, pero no lo
  -- escribio el cliente: no abre la ventana de 24 horas ni queda sin leer.
  IF v_cambio IN ('user_changed_number', 'user_changed_user_id') THEN
    RETURN 'nuevos';
  END IF;

  -- El nombre y el nombre de usuario son los que el cliente tiene puestos en WhatsApp:
  -- se toman los mas recientes que lleguen (puede cambiarlos), y si un aviso no los trae
  -- se conservan los anteriores. Un aviso puede llegar fuera de orden (Meta reintenta
  -- hasta 7 dias): el texto del ultimo mensaje solo cambia si este es, de verdad, el mas
  -- reciente. La ventana de 24 horas y lo que falta por leer son solo de lo que escribe
  -- el cliente. Si el negocio contesto despues desde su telefono, ya lo leyo. Un retiro no
  -- le pone nada a una conversacion que la tienda vacio.
  UPDATE public.conversaciones_whatsapp
     SET nombre_perfil        = coalesce(v_contacto.nombre, nombre_perfil),
         usuario_perfil       = coalesce(v_contacto.usuario, usuario_perfil),
         ultimo_mensaje_texto = CASE WHEN ultimo_mensaje_at > v_momento THEN ultimo_mensaje_texto
                                     WHEN v_retira THEN E'Se elimin\u00f3 este mensaje'
                                     ELSE left(coalesce(v_texto, '[' || v_tipo || ']'), 160) END,
         ultimo_mensaje_at    = GREATEST(ultimo_mensaje_at, v_momento),
         ultimo_entrante_at   = CASE WHEN p_sale OR v_retira THEN ultimo_entrante_at
                                     ELSE GREATEST(ultimo_entrante_at, v_momento) END,
         no_leidos            = CASE WHEN p_sale AND NOT v_retira AND v_momento > ultimo_entrante_at THEN 0
                                     ELSE no_leidos + (NOT p_sale AND NOT v_retira)::integer END,
         updated_at           = now()
   WHERE id = v_conv_id
     AND NOT (v_retira AND v_borrada IS NOT NULL);

  -- El estado de lo que se mando pudo llegar antes que su aviso.
  IF p_sale THEN
    UPDATE public.mensajes_whatsapp m
       SET estado = h.estado, error_codigo = h.error_codigo, error_detalle = h.error_detalle
      FROM public.estados_huerfanos_whatsapp h
     WHERE m.wamid = v_wamid
       AND h.wamid = v_wamid
       AND h.negocio_id = p_negocio_id
       AND public.whatsapp_rango_estado(h.estado) > public.whatsapp_rango_estado(m.estado);
  END IF;

  RETURN CASE WHEN v_retira THEN 'eliminados' WHEN p_sale THEN 'ecos' ELSE 'nuevos' END;
END;
$$;

CREATE OR REPLACE FUNCTION public.ingerir_webhook_whatsapp(
  p_firma  TEXT,
  p_cuerpo TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET statement_timeout = '8s'
AS $$
DECLARE
  c_ceros     CONSTANT JSONB := '{"duplicado":false,"nuevos":0,"ecos":0,"editados":0,"eliminados":0,"estados":0,"estados_sin_mensaje":0,"sin_canal":0,"ignorados":0,"fallidos":0}';
  v_secreto   TEXT;
  v_firma     TEXT;
  v_esperada  TEXT;
  v_huella    TEXT;
  v_cuerpo    JSONB;
  v_evento_id UUID;
  v_entry     JSONB;
  v_change    JSONB;
  v_value     JSONB;
  v_phone     TEXT;
  v_canal     RECORD;
  v_listas    TEXT[];
  v_lista     TEXT;
  v_dato      JSONB;
  v_que       TEXT;
  v_cuentas   TEXT[] := '{}';
  v_codigo    TEXT;
  v_resultado JSONB;
BEGIN
  -- 4.1 Firma. Un fallo de firma es P0401 (codigo propio de este repo): la
  -- ruta lo traduce a 401. El 42501 queda reservado para un fallo de
  -- privilegios de verdad (perder el acceso al Vault o a pgcrypto), que la
  -- ruta reporta a Sentry como 500 para que Meta reintente y alguien lo vea.
  IF p_firma IS NULL OR p_cuerpo IS NULL THEN
    RAISE EXCEPTION 'Falta la firma o el cuerpo.' USING ERRCODE = 'P0401';
  END IF;

  v_firma := lower(btrim(p_firma));
  IF v_firma LIKE 'sha256=%' THEN
    v_firma := substr(v_firma, 8);
  END IF;
  IF v_firma !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Firma mal formada.' USING ERRCODE = 'P0401';
  END IF;

  -- Meta documenta 3 MB como tamano maximo de un aviso (puede traer hasta
  -- 1000 cambios agrupados). La ruta aplica el mismo tope antes de llamar.
  IF octet_length(p_cuerpo) > 3145728 THEN
    RAISE EXCEPTION 'Cuerpo demasiado grande.' USING ERRCODE = '22023';
  END IF;

  SELECT decrypted_secret
    INTO v_secreto
    FROM vault.decrypted_secrets
   WHERE name = 'whatsapp_app_secret'
   ORDER BY created_at DESC
   LIMIT 1;

  IF v_secreto IS NULL OR v_secreto = '' THEN
    RAISE EXCEPTION 'Falta el secreto whatsapp_app_secret en el Vault.' USING ERRCODE = '55000';
  END IF;

  v_esperada := encode(
    extensions.hmac(convert_to(p_cuerpo, 'UTF8'), convert_to(v_secreto, 'UTF8'), 'sha256'),
    'hex'
  );

  -- Se comparan los resumenes de las dos firmas, no las firmas: asi el tiempo
  -- de la comparacion no depende de cuantos caracteres acerto quien la mando.
  IF sha256(convert_to(v_esperada, 'UTF8')) <> sha256(convert_to(v_firma, 'UTF8')) THEN
    RAISE EXCEPTION 'La firma no coincide.' USING ERRCODE = 'P0401';
  END IF;

  -- 4.2 Cuerpo. jsonb no admite dos cosas que JSON si: U+0000 y medio emoji (un
  -- texto cortado a la mitad). Si el cast falla, se quitan esos escapes y se
  -- reintenta; \1 devuelve lo que se queda: la barra escapada y el emoji entero.
  -- La firma y la huella son del cuerpo crudo, asi que esto no las cambia.
  BEGIN
    v_cuerpo := p_cuerpo::jsonb;
  EXCEPTION WHEN OTHERS THEN
    BEGIN
      v_cuerpo := regexp_replace(p_cuerpo,
        '(\\\\|\\u[dD][89abAB][0-9a-fA-F]{2}\\u[dD][c-fC-F][0-9a-fA-F]{2})|\\u[dD][89a-fA-F][0-9a-fA-F]{2}|\\u0000',
        '\1', 'g')::jsonb;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'El cuerpo no es JSON valido.' USING ERRCODE = '22023';
    END;
  END;

  IF jsonb_typeof(v_cuerpo) <> 'object'
     OR v_cuerpo->>'object' IS DISTINCT FROM 'whatsapp_business_account' THEN
    RETURN c_ceros || '{"ignorados":1}';
  END IF;

  -- 4.3 Idempotencia: el mismo cuerpo, una sola vez.
  v_huella := encode(sha256(convert_to(p_cuerpo, 'UTF8')), 'hex');

  INSERT INTO public.eventos_webhook_whatsapp (huella, cuerpo)
  VALUES (v_huella, v_cuerpo)
  ON CONFLICT (huella) DO NOTHING
  RETURNING id INTO v_evento_id;

  IF v_evento_id IS NULL THEN
    RETURN c_ceros || '{"duplicado":true}';
  END IF;

  -- Un solo cerrojo para todos los avisos. Uno por numero permitiria que dos
  -- avisos con varios numeros en distinto orden se bloquearan entre si
  -- (40P01); con el volumen de un webhook (segundos entre avisos) este
  -- cerrojo unico no cuesta nada y no puede abrazarse.
  PERFORM pg_advisory_xact_lock(hashtext('whatsapp:webhook'));

  -- 4.4 Recorrer entry[].changes[].value. En v_cuentas va lo que dejo cada evento.
  IF jsonb_typeof(v_cuerpo->'entry') IS DISTINCT FROM 'array' THEN
    v_cuentas := array_append(v_cuentas, 'ignorados');
  ELSE
  FOR v_entry IN SELECT e FROM jsonb_array_elements(v_cuerpo->'entry') AS t(e) LOOP
    IF jsonb_typeof(v_entry->'changes') IS DISTINCT FROM 'array' THEN
      v_cuentas := array_append(v_cuentas, 'ignorados');
      CONTINUE;
    END IF;

    FOR v_change IN SELECT c FROM jsonb_array_elements(v_entry->'changes') AS t(c) LOOP
      v_value  := v_change->'value';

      -- Lo que le paso a una cuenta entera: no dice de que numero.
      IF v_change->>'field' = 'account_update' THEN
        v_cuentas := array_append(v_cuentas, public.whatsapp_ingerir_cuenta(v_value, v_entry->>'time'));
        CONTINUE;
      END IF;

      v_phone  := v_value->'metadata'->>'phone_number_id';
      v_listas := CASE v_change->>'field'
                    WHEN 'messages'           THEN ARRAY['messages', 'statuses']
                    WHEN 'smb_message_echoes' THEN ARRAY['message_echoes']
                  END;

      -- Un campo que no conocemos, o sin numero: se cuenta y se sigue con los demas.
      IF v_listas IS NULL OR v_phone IS NULL OR v_phone !~ '^[0-9]{5,32}$' THEN
        v_cuentas := array_append(v_cuentas, 'ignorados');
        CONTINUE;
      END IF;

      -- Sin filtro por estado: un numero pausado sigue recibiendo. La pausa
      -- solo impide responder (preparar_envio_whatsapp). Lo que llegue a un
      -- numero pausado no puede perderse: Meta no lo volveria a mandar.
      SELECT id, negocio_id, conexion, conectada_at
        INTO v_canal
        FROM public.canales_whatsapp
       WHERE phone_number_id = v_phone;

      IF NOT FOUND THEN
        -- Un numero que nadie conecto todavia: no se guarda nada suyo (abajo
        -- se recorta el evento crudo si no produjo nada).
        v_cuentas := array_append(v_cuentas, 'sin_canal');
        CONTINUE;
      END IF;

      FOREACH v_lista IN ARRAY v_listas LOOP
        CONTINUE WHEN jsonb_typeof(v_value->v_lista) IS DISTINCT FROM 'array';

        FOR v_dato IN SELECT d FROM jsonb_array_elements(v_value->v_lista) AS t(d) LOOP
          -- Un numero que su tienda solto cuenta como uno que nadie conecto, y de antes de que
          -- lo conectara no entra nada. Pero lo que alguien retira se retira tambien aqui.
          -- WhatsApp manda la hora en segundos enteros.
          IF (v_canal.conexion = 'desconectada'
              OR public.whatsapp_momento(v_dato->>'timestamp') < date_trunc('second', v_canal.conectada_at))
             AND NOT EXISTS (SELECT 1 FROM public.mensajes_whatsapp
                              WHERE wamid = v_dato->'revoke'->>'original_message_id' AND v_dato->>'type' = 'revoke'
                                AND negocio_id = v_canal.negocio_id) THEN
            v_cuentas := array_append(v_cuentas, 'sin_canal');
            CONTINUE;
          END IF;

          -- Un evento con datos que la base no admite no puede tirar a los demas: Meta
          -- repetiria el aviso entero, igual, 7 dias. Un fallo de otra clase (la base
          -- caida, sin tiempo) si sube, para que lo reintente.
          BEGIN
            IF v_lista = 'statuses' THEN
              v_que := public.whatsapp_ingerir_estado(v_canal.id, v_canal.negocio_id, v_dato);
            ELSE
              v_que := public.whatsapp_ingerir_mensaje(v_canal.id, v_canal.negocio_id, v_dato,
                                                       v_value->'contacts', v_lista = 'message_echoes');
            END IF;
          EXCEPTION WHEN data_exception OR integrity_constraint_violation THEN
            v_que    := 'fallidos';
            v_codigo := SQLSTATE;
          END;
          v_cuentas := array_append(v_cuentas, v_que);
        END LOOP;
      END LOOP;
    END LOOP;
  END LOOP;
  END IF;

  -- El codigo es del ultimo evento que no se pudo guardar. La ruta avisa con el.
  v_resultado := c_ceros || jsonb_strip_nulls(jsonb_build_object('codigo', v_codigo)) || coalesce(
    (SELECT jsonb_object_agg(que, veces)
       FROM (SELECT que, count(*) AS veces FROM unnest(v_cuentas) AS t(que) WHERE que IS NOT NULL GROUP BY que) c), '{}');

  -- Minimizacion: un aviso que no dejo nada en la bandeja (numero sin
  -- conectar, solo ruido) no conserva su contenido ni 7 dias; quedan la
  -- huella (idempotencia), el resumen y los numeros que traia, que es lo que
  -- hace falta para depurar "no me llegan mensajes". Tampoco si trae algo de un
  -- numero que su tienda solto. (Con = ANY no se sabria: lo repetido deja un NULL en
  -- v_cuentas.)
  UPDATE public.eventos_webhook_whatsapp
     SET resultado = v_resultado,
         cuerpo    = CASE WHEN v_cuentas && ARRAY['nuevos', 'ecos', 'editados', 'eliminados', 'estados', 'estados_sin_mensaje', 'fallidos']
                           AND array_position(v_cuentas, 'sin_canal') IS NULL
                          THEN cuerpo ELSE public.whatsapp_aviso_recortado(v_cuerpo) END
   WHERE id = v_evento_id;

  RETURN v_resultado;
END;
$$;

-- ---------------------------------------------------------------------------
-- 5. Lo que llega de Instagram y Messenger. Parten de 20261222235500 y 20261228001000.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.meta_anotar_saliente(
  p_conversacion_id UUID,
  p_mid             TEXT,
  p_tipo            TEXT,
  p_texto           TEXT,
  p_momento         TIMESTAMPTZ
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.mensajes_meta WHERE conversacion_id = p_conversacion_id AND mid = p_mid) THEN
    RETURN FALSE;
  END IF;

  -- El mas viejo con el mismo texto. Solo los de esos minutos: uno sin confirmar
  -- de hace horas no se da por enviado porque hoy se escriba lo mismo. Del que la
  -- tienda ya borro no queda texto: se reconoce por la hora.
  UPDATE public.mensajes_meta
     SET mid = p_mid, estado = 'enviado'
   WHERE id = (
     SELECT id
       FROM public.mensajes_meta
      WHERE conversacion_id = p_conversacion_id
        AND estado = 'pendiente'
        AND (texto = p_texto OR (tipo = 'deleted' AND marca_tiempo >= p_momento - interval '2 minutes'))
        AND marca_tiempo BETWEEN p_momento - interval '10 minutes' AND p_momento + interval '2 minutes'
      ORDER BY tipo = 'deleted', marca_tiempo, created_at
      LIMIT 1
   );

  IF NOT FOUND THEN
    INSERT INTO public.mensajes_meta (conversacion_id, negocio_id, direccion, mid, tipo, texto, estado, marca_tiempo)
    SELECT id, negocio_id, 'saliente', p_mid, p_tipo, p_texto, 'enviado', p_momento
      FROM public.conversaciones_meta
     WHERE id = p_conversacion_id;
  END IF;

  PERFORM public.meta_aplicar_marcas(p_conversacion_id);
  PERFORM public.meta_refrescar_conversacion(p_conversacion_id);
  RETURN TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.meta_ingerir_evento(
  p_plataforma TEXT,
  p_entrada    TEXT,
  p_evento     JSONB
)
RETURNS TEXT
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_msg      JSONB   := p_evento->'message';
  v_de       TEXT    := p_evento->'sender'->>'id';
  v_para     TEXT    := p_evento->'recipient'->>'id';
  -- Lo que sale de la cuenta trae los lados al reves que lo que recibe.
  v_sale     BOOLEAN := coalesce(v_msg->>'is_echo' = 'true', false) OR coalesce(v_de = p_entrada, false);
  v_cuenta   TEXT    := CASE WHEN v_sale THEN v_de ELSE v_para END;
  v_contacto TEXT    := CASE WHEN v_sale THEN v_para ELSE v_de END;
  v_momento  TIMESTAMPTZ := public.meta_momento(p_evento->>'timestamp');
  v_canal    RECORD;
  v_conv_id  UUID;
  -- Hasta donde borro la tienda esta conversacion, y si no tiene nada que ensenar.
  v_borrada  TIMESTAMPTZ;
  v_vacia    BOOLEAN;
  v_leido    BOOLEAN;
  v_hasta    TIMESTAMPTZ;
  v_mid      TEXT;
  v_tipo     TEXT;
  v_texto    TEXT;
  v_edicion  INTEGER := 0;
BEGIN
  IF v_cuenta IS NULL OR v_contacto IS NULL OR v_contacto = v_cuenta OR v_contacto !~ '^[0-9]{5,32}$' THEN
    RETURN 'ignorados';
  END IF;

  -- Sin filtro por estado: una cuenta en pausa sigue recibiendo.
  SELECT id, negocio_id, conexion, conectada_at
    INTO v_canal
    FROM public.canales_meta
   WHERE plataforma = p_plataforma
     AND cuenta_id = v_cuenta;
  IF NOT FOUND THEN
    RETURN 'sin_canal';
  END IF;

  SELECT id, borrada_hasta, ultimo_mensaje_at IS NULL
    INTO v_conv_id, v_borrada, v_vacia
    FROM public.conversaciones_meta
   WHERE canal_id = v_canal.id
     AND contacto_id = v_contacto;

  -- Una cuenta que su tienda solto cuenta como una que nadie conecto, y de antes de que la tienda la conectara no entra
  -- nada. Pero lo que se borra en Meta se borra tambien aqui, si estaba guardado.
  IF (v_canal.conexion = 'desconectada' OR v_momento < v_canal.conectada_at)
     AND NOT EXISTS (SELECT 1 FROM public.mensajes_meta
                      WHERE conversacion_id = v_conv_id AND mid = v_msg->>'mid' AND v_msg->>'is_deleted' = 'true') THEN
    RETURN 'sin_canal';
  END IF;

  -- Entregado y leido. Messenger manda la hora hasta la que vale; Instagram, el
  -- mensaje que se leyo.
  IF jsonb_typeof(p_evento->'read') = 'object' OR jsonb_typeof(p_evento->'delivery') = 'object' THEN
    v_leido := jsonb_typeof(p_evento->'read') = 'object';
    IF p_evento->'read'->>'mid' IS NOT NULL THEN
      SELECT marca_tiempo INTO v_hasta
        FROM public.mensajes_meta
       WHERE conversacion_id = v_conv_id AND mid = p_evento->'read'->>'mid';
      v_hasta := coalesce(v_hasta, v_momento);
    ELSIF coalesce(p_evento->'read'->>'watermark', p_evento->'delivery'->>'watermark') IS NOT NULL THEN
      v_hasta := public.meta_momento(coalesce(p_evento->'read'->>'watermark', p_evento->'delivery'->>'watermark'));
    END IF;

    IF v_conv_id IS NULL OR v_hasta IS NULL OR v_vacia THEN
      RETURN 'ignorados';
    END IF;

    UPDATE public.conversaciones_meta
       SET entregado_hasta = GREATEST(entregado_hasta, v_hasta),
           leido_hasta     = CASE WHEN v_leido THEN GREATEST(leido_hasta, v_hasta) ELSE leido_hasta END
     WHERE id = v_conv_id;
    PERFORM public.meta_aplicar_marcas(v_conv_id);
    RETURN 'estados';
  END IF;

  IF jsonb_typeof(p_evento->'message_edit') = 'object' THEN
    IF coalesce(p_evento->'message_edit'->>'num_edit', '') !~ '^[0-9]{1,6}$' THEN
      RETURN 'ignorados';
    END IF;
    v_edicion := (p_evento->'message_edit'->>'num_edit')::integer;
    v_mid     := p_evento->'message_edit'->>'mid';
    v_tipo    := 'text';
    v_texto   := public.meta_texto(p_evento->'message_edit'->>'text');

    UPDATE public.mensajes_meta
       SET texto     = v_texto,
           ediciones = v_edicion
     WHERE conversacion_id = v_conv_id
       AND mid = v_mid
       AND tipo <> 'deleted'
       AND ediciones < v_edicion;
    IF FOUND THEN
      PERFORM public.meta_refrescar_conversacion(v_conv_id);
      RETURN 'editados';
    END IF;

    -- Llego antes que su mensaje: sigue como si fuera el. Si el mensaje ya esta
    -- (borrado, o con una edicion mas nueva), el INSERT del final no lo toca.
    IF v_sale OR v_texto IS NULL THEN
      RETURN 'ignorados';
    END IF;

  -- Un boton que toca la persona cuenta como mensaje suyo: abre la ventana.
  ELSIF jsonb_typeof(p_evento->'postback') = 'object' THEN
    v_mid   := p_evento->'postback'->>'mid';
    v_tipo  := 'postback';
    v_texto := public.meta_texto(p_evento->'postback'->>'title');
  ELSE
    v_mid   := v_msg->>'mid';
    v_tipo  := public.meta_tipo_de_mensaje(v_msg);
    v_texto := public.meta_texto(v_msg->>'text');
  END IF;

  -- Aqui caen tambien las reacciones y lo demas que la bandeja no muestra.
  IF v_mid IS NULL OR v_mid !~ '^[!-~]+$' OR char_length(v_mid) NOT BETWEEN 5 AND 512 THEN
    RETURN 'ignorados';
  END IF;

  -- Lo que la tienda borro no regresa si Meta repite su aviso. Una edicion trae su propia hora, hasta 15 minutos despues;
  -- lo que salio de la cuenta, la de Meta, que va un poco despues de la nuestra.
  IF v_tipo <> 'deleted' AND v_momento <= v_borrada + (CASE WHEN v_edicion > 0 THEN interval '20 minutes'
                                                            WHEN v_sale THEN interval '2 minutes' ELSE interval '0' END) THEN
    RETURN 'ignorados';
  END IF;

  -- De un retiro nace vacia, y de una vacia no se pide el nombre.
  IF v_conv_id IS NULL THEN
    INSERT INTO public.conversaciones_meta (canal_id, negocio_id, plataforma, contacto_id, perfil_consultado_at)
    VALUES (v_canal.id, v_canal.negocio_id, p_plataforma, v_contacto, CASE WHEN v_tipo = 'deleted' THEN now() END)
    RETURNING id INTO v_conv_id;
  END IF;

  -- La fila se queda aunque el mensaje no hubiera llegado: si el borrado gana la
  -- carrera, el texto que llegue despues ya no se guarda. Va junto a lo que borro la
  -- tienda, y no abre una conversacion vacia: anular un envio no tiene limite de tiempo, y
  -- puede ser de una que se borro hace meses y ya ni fila tiene.
  IF v_tipo = 'deleted' THEN
    INSERT INTO public.mensajes_meta (conversacion_id, negocio_id, direccion, mid, tipo, estado, marca_tiempo)
    VALUES (v_conv_id, v_canal.negocio_id,
            CASE WHEN v_sale THEN 'saliente' ELSE 'entrante' END, v_mid, 'deleted',
            CASE WHEN v_sale THEN 'enviado' ELSE 'recibido' END, LEAST(v_momento, v_borrada))
    ON CONFLICT (conversacion_id, mid) DO UPDATE SET tipo = 'deleted', texto = NULL;
    IF v_vacia IS FALSE THEN
      PERFORM public.meta_refrescar_conversacion(v_conv_id);
    END IF;
    RETURN 'eliminados';
  END IF;

  IF v_sale THEN
    IF NOT public.meta_anotar_saliente(v_conv_id, v_mid, v_tipo, v_texto, v_momento) THEN
      RETURN 'ignorados';
    END IF;
    -- Contesto despues de lo ultimo que le escribieron: ya lo leyo.
    UPDATE public.conversaciones_meta SET no_leidos = 0
     WHERE id = v_conv_id AND no_leidos > 0 AND v_momento > ultimo_entrante_at;
    -- Abrio una vacia: su nombre se vuelve a pedir, como cuando la abre la persona.
    IF v_vacia THEN
      UPDATE public.conversaciones_meta SET perfil_consultado_at = NULL WHERE id = v_conv_id;
    END IF;
    RETURN 'ecos';
  END IF;

  INSERT INTO public.mensajes_meta (conversacion_id, negocio_id, direccion, mid, tipo, texto, ediciones, estado, marca_tiempo)
  VALUES (v_conv_id, v_canal.negocio_id, 'entrante', v_mid, v_tipo, v_texto, v_edicion, 'recibido', v_momento)
  ON CONFLICT (conversacion_id, mid) DO NOTHING;
  IF NOT FOUND THEN
    RETURN 'ignorados';
  END IF;

  PERFORM public.meta_refrescar_conversacion(v_conv_id, v_momento);
  RETURN 'nuevos';
END;
$$;

CREATE OR REPLACE FUNCTION public.guardar_perfil_conversacion_meta(
  p_conversacion_id UUID,
  p_nombre          TEXT DEFAULT NULL,
  p_usuario         TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION E'Necesitas iniciar sesi\u00f3n.' USING ERRCODE = '42501';
  END IF;

  -- A una que se borro mientras Meta contestaba no se le vuelve a poner nombre.
  UPDATE public.conversaciones_meta
     SET nombre_perfil        = coalesce(left(public.meta_texto(p_nombre), 128), nombre_perfil),
         usuario_perfil       = CASE WHEN p_usuario ~ '^[A-Za-z0-9._]{1,64}$' THEN p_usuario ELSE usuario_perfil END,
         perfil_consultado_at = now()
   WHERE id = p_conversacion_id
     AND negocio_id = v_uid
     AND NOT (borrada_hasta IS NOT NULL AND ultimo_mensaje_at IS NULL);

  RETURN FOUND;
END;
$$;

-- ---------------------------------------------------------------------------
-- 6. Conectar, desconectar, el panel del equipo y la baja de una cuenta. Parten de 20261228001000, 20261228000000,
--    20261222235500, 20261223160000 y 20261223233000.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.terminar_conexion_de_red(p_negocio_id UUID, p_comprobante_hash TEXT, p_cuenta_id TEXT)
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_int    redes_privadas.intentos%ROWTYPE;
  v_op     JSONB;
  v_nombre TEXT;
  v_pagina TEXT;
  v_canal  UUID;
BEGIN
  PERFORM redes_privadas.exigir_que_pueda_conectar(p_negocio_id);

  -- El mismo error si no existe o si es de otra tienda: no se dice cual.
  SELECT * INTO v_int FROM redes_privadas.intentos
   WHERE comprobante_hash = p_comprobante_hash AND negocio_id = p_negocio_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION E'No encontramos esta conexi\u00f3n. Empieza de nuevo.' USING ERRCODE = 'P0002';
  END IF;
  IF v_int.paso <> 'por_confirmar' OR v_int.vence_at <= now() THEN
    RAISE EXCEPTION E'Esta conexi\u00f3n ya se us\u00f3 o se venci\u00f3. Empieza de nuevo.' USING ERRCODE = '55000';
  END IF;
  SELECT o INTO v_op FROM jsonb_array_elements(v_int.opciones) o WHERE o->>'cuenta_id' = p_cuenta_id LIMIT 1;
  IF v_op IS NULL THEN
    RAISE EXCEPTION 'Esa cuenta no es de las que compartiste.' USING ERRCODE = '22023';
  END IF;
  v_nombre := nullif(btrim(v_op->>'nombre'), '');

  -- ON CONFLICT no toca `estado`: si el equipo lo pauso, reconectar no quita la pausa. Y conectada_at solo se mueve si la
  -- habia soltado: si la tenia, lo que Meta entregue tarde sigue siendo suyo.
  IF v_int.red = 'whatsapp' THEN
    BEGIN
      INSERT INTO public.canales_whatsapp AS c
             (negocio_id, phone_number_id, waba_id, numero_mostrado, conectado_por, origen, conexion, conexion_at, conectada_at,
              convive_con_telefono)
      VALUES (p_negocio_id, p_cuenta_id, v_op->>'waba_id',
              CASE WHEN v_nombre ~ '^\+?[0-9][0-9 ()-]{5,23}$' THEN v_nombre END,
              p_negocio_id, 'vendedor', 'conectando', now(), now(), coalesce((v_op->>'convive')::boolean, false))
      ON CONFLICT (phone_number_id) DO UPDATE
         SET waba_id = EXCLUDED.waba_id,
             numero_mostrado = coalesce(EXCLUDED.numero_mostrado, c.numero_mostrado),
             conectado_por = EXCLUDED.conectado_por, origen = 'vendedor', conexion = 'conectando',
             conectada_at = CASE WHEN c.conexion = 'desconectada' THEN now() ELSE c.conectada_at END,
             conexion_at = now(), convive_con_telefono = EXCLUDED.convive_con_telefono, updated_at = now()
       WHERE c.negocio_id = p_negocio_id
      RETURNING c.id INTO v_canal;
    EXCEPTION WHEN unique_violation THEN
      -- Un numero por tienda (UNIQUE de negocio_id). Tambien si conecta dos a la vez: aqui choca el segundo.
      RAISE EXCEPTION E'Ya tienes otro n\u00famero conectado. Quita ese primero.' USING ERRCODE = '23505';
    END;
  ELSE
    -- El mismo candado que toma el aviso de Meta al guardar un mensaje, y el equipo al conectar una cuenta.
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('meta:webhook'));
    v_pagina := coalesce(v_op->>'pagina_id', p_cuenta_id);
    IF EXISTS (SELECT 1 FROM public.canales_meta
                WHERE negocio_id = p_negocio_id AND plataforma = v_int.red AND cuenta_id <> p_cuenta_id) THEN
      RAISE EXCEPTION 'Ya tienes otra cuenta conectada. Quita esa primero.' USING ERRCODE = '23505';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.canales_meta WHERE pagina_id = v_pagina AND negocio_id <> p_negocio_id) THEN
      INSERT INTO public.canales_meta AS c
             (negocio_id, plataforma, cuenta_id, pagina_id, nombre_mostrado, conectado_por, origen, conexion, conexion_at, conectada_at)
      VALUES (p_negocio_id, v_int.red, p_cuenta_id, v_pagina, left(v_nombre, 100), p_negocio_id, 'vendedor', 'conectando', now(), now())
      ON CONFLICT (plataforma, cuenta_id) DO UPDATE
         SET pagina_id = EXCLUDED.pagina_id,
             nombre_mostrado = coalesce(EXCLUDED.nombre_mostrado, c.nombre_mostrado),
             conectado_por = EXCLUDED.conectado_por, origen = 'vendedor', conexion = 'conectando',
             conectada_at = CASE WHEN c.conexion = 'desconectada' THEN now() ELSE c.conectada_at END,
             conexion_at = now(), updated_at = now()
       WHERE c.negocio_id = p_negocio_id
      RETURNING c.id INTO v_canal;
    END IF;
  END IF;
  IF v_canal IS NULL THEN
    RAISE EXCEPTION E'Esa cuenta ya est\u00e1 conectada a otra tienda de VICINO.' USING ERRCODE = '23505';
  END IF;

  UPDATE redes_privadas.llaves
     SET estado = 'retirada', retirada_por = 'reemplazada', llave_cifrada = NULL, updated_at = now()
   WHERE estado = 'activa' AND (canal_whatsapp_id = v_canal OR canal_meta_id = v_canal);
  UPDATE redes_privadas.llaves
     SET estado = 'activa', updated_at = now(),
         canal_whatsapp_id = CASE WHEN v_int.red = 'whatsapp' THEN v_canal END,
         canal_meta_id     = CASE WHEN v_int.red <> 'whatsapp' THEN v_canal END
   WHERE intento_id = v_int.id AND estado = 'pendiente';
  IF NOT FOUND THEN
    RAISE EXCEPTION E'Esta conexi\u00f3n se venci\u00f3. Empieza de nuevo.' USING ERRCODE = '55000';
  END IF;
  UPDATE redes_privadas.intentos SET paso = 'terminado', opciones = '[]'::jsonb WHERE id = v_int.id;
  RETURN v_canal;
END;
$$;

CREATE OR REPLACE FUNCTION public.desconectar_mi_red(p_red TEXT, p_canal_id UUID)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_mia BOOLEAN;
BEGIN
  -- Desconectarla otra vez no mueve la fecha: de ella salen los 30 dias que siguen sus conversaciones.
  IF p_red = 'whatsapp' THEN
    UPDATE public.canales_whatsapp
       SET conexion = 'desconectada', conexion_at = CASE WHEN conexion = 'desconectada' THEN conexion_at ELSE now() END
     WHERE id = p_canal_id AND negocio_id = v_uid AND origen = 'vendedor';
  ELSE
    UPDATE public.canales_meta
       SET conexion = 'desconectada', conexion_at = CASE WHEN conexion = 'desconectada' THEN conexion_at ELSE now() END
     WHERE id = p_canal_id AND plataforma = p_red AND negocio_id = v_uid AND origen = 'vendedor';
  END IF;
  v_mia := FOUND;
  IF v_mia THEN
    UPDATE redes_privadas.llaves
       SET estado = 'retirada', retirada_por = 'desconectada', llave_cifrada = NULL, updated_at = now()
     WHERE estado = 'activa' AND negocio_id = v_uid
       AND p_canal_id = coalesce(canal_whatsapp_id, canal_meta_id);
  END IF;
  RETURN v_mia;
END;
$$;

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

CREATE OR REPLACE FUNCTION public.eliminar_canal_whatsapp(p_canal_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid     UUID := auth.uid();
  v_negocio UUID;
BEGIN
  IF v_uid IS NULL OR NOT public.has_role(v_uid, 'admin'::public.app_role) THEN
    RAISE EXCEPTION E'Solo un administrador puede desconectar n\u00fameros.' USING ERRCODE = '42501';
  END IF;

  IF p_canal_id IS NULL THEN
    RAISE EXCEPTION 'Falta el canal.' USING ERRCODE = '22023';
  END IF;

  -- Que no se cruce con un aviso que esta guardando en estas conversaciones. Y con su fila tomada, tampoco con su tienda:
  -- volver a conectarlo no toma ese candado, y se borraria ya conectado.
  PERFORM pg_advisory_xact_lock(hashtext('whatsapp:webhook'));
  PERFORM 1 FROM public.canales_whatsapp WHERE id = p_canal_id FOR UPDATE;

  -- El que conecto su tienda y no ha soltado, solo ella: igual que una cuenta de Instagram o Messenger.
  IF EXISTS (SELECT 1 FROM public.canales_whatsapp WHERE id = p_canal_id AND origen = 'vendedor' AND conexion <> 'desconectada') THEN
    RAISE EXCEPTION E'Este n\u00famero lo conect\u00f3 su tienda: solo ella lo desconecta, desde \u00abMis redes\u00bb. Aqu\u00ed lo puedes pausar.'
      USING ERRCODE = '22023';
  END IF;

  -- Antes que el numero: sin el ya no se sabria cuales son sus avisos.
  PERFORM redes_privadas.vaciar_avisos(p_canal_id);

  DELETE FROM public.canales_whatsapp WHERE id = p_canal_id
  RETURNING negocio_id INTO v_negocio;

  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  -- Se anota aqui, en la misma transaccion que el cambio.
  INSERT INTO public.audit_log (actor_id, action, target_type, target_id, metadata)
  VALUES (v_uid, 'disconnect_whatsapp_channel', 'whatsapp_channel', p_canal_id::text,
          jsonb_build_object('userId', v_negocio));

  RETURN TRUE;
END;
$$;

-- A la baja de una cuenta solo se le agrega esto, antes de que se vaya su perfil: con el se van sus numeros, y sin ellos ya no
-- se sabria cuales son sus avisos. Lo demas queda como este en esta base. El candado va hasta aqui, y solo si conecto un
-- WhatsApp, para no detener los avisos de todos mientras se borra lo demas. Repetirlo no hace nada.
DO $baja$
DECLARE
  c_antes CONSTANT TEXT := '-- Profile (last, before auth.users)';
  v_hoy   TEXT := pg_catalog.pg_get_functiondef('public.delete_user_data(uuid)'::regprocedure);
BEGIN
  IF strpos(v_hoy, 'redes_privadas.vaciar_avisos') = 0 THEN
    EXECUTE replace(v_hoy, c_antes, $nuevo$-- Avisos guardados de su WhatsApp (20261231001100): se vacian.
  IF EXISTS (SELECT 1 FROM public.canales_whatsapp WHERE negocio_id = target_user_id) THEN
    PERFORM pg_advisory_xact_lock(hashtext('whatsapp:webhook'));
    SELECT coalesce(sum(redes_privadas.vaciar_avisos(id)), 0) INTO cnt
      FROM public.canales_whatsapp WHERE negocio_id = target_user_id;
    deleted_summary := deleted_summary || jsonb_build_object('whatsapp_avisos_vaciados', cnt);
  END IF;

  $nuevo$ || c_antes);
  END IF;
END
$baja$;

-- ---------------------------------------------------------------------------
-- 7. Quien ejecuta que. Lo que nace en public queda abierto a todos: se cierra, se abre a la tienda y se comprueba.
-- ---------------------------------------------------------------------------

DO $permisos$
DECLARE
  v     RECORD;
  v_rol TEXT;
BEGIN
  FOR v IN
    SELECT * FROM (VALUES
      ('public.borrar_mensaje_de_red(text,uuid)', 'authenticated'),
      ('public.borrar_conversacion_de_red(text,uuid,timestamptz)', 'authenticated'),
      ('public.quitar_mi_red(text,uuid)', 'authenticated'),
      ('redes_privadas.vaciar_avisos(uuid,timestamptz,text[])', NULL),
      ('redes_privadas.vaciar_conversacion(text,uuid,timestamptz)', NULL),
      ('redes_privadas.quitar_canal(text,uuid,integer)', NULL),
      ('redes_privadas.limpiar_mis_redes(integer)', NULL)
    ) AS t(funcion, rol)
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', v.funcion);
    IF v.rol IS NOT NULL THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I', v.funcion, v.rol);
    END IF;
    FOREACH v_rol IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
      IF has_function_privilege(v_rol, v.funcion, 'EXECUTE') <> (v_rol IS NOT DISTINCT FROM v.rol) THEN
        RAISE EXCEPTION '%: permisos inesperados para %', v.funcion, v_rol;
      END IF;
    END LOOP;
  END LOOP;
END
$permisos$;

-- De 3:00 a 3:55 en Puebla, una tanda cada cinco minutos.
DO $cron$
BEGIN
  PERFORM cron.schedule('limpiar-mis-redes', '*/5 9 * * *', 'SELECT redes_privadas.limpiar_mis_redes()');
END
$cron$;

-- ---------------------------------------------------------------------------
-- 8. Lo que tiene que quedar. Si algo no cuadra, no se aplica nada.
-- ---------------------------------------------------------------------------

DO $verify$
DECLARE
  v     RECORD;
  v_rol TEXT;
BEGIN
  -- Las once, con el cuerpo de aqui y como estaban: su dueno, con que permisos corren y quien las llama. `rol` es el unico de
  -- fuera que la llama; vacio, ninguno.
  FOR v IN SELECT * FROM (VALUES
      ('public.whatsapp_unir_conversaciones(uuid,uuid)',                 'f29cae17fc4bd787796790da27b6db33', false, '""',     NULL),
      ('public.whatsapp_ingerir_mensaje(uuid,uuid,jsonb,jsonb,boolean)', '225f52679f7fe28d77b2f6ecea8cacdc', false, '""',     NULL),
      ('public.ingerir_webhook_whatsapp(text,text)',                     'd5d188ded0c6f9d53fe0e6300d17e6d4', true,  '""',     'anon'),
      ('public.meta_anotar_saliente(uuid,text,text,text,timestamptz)',   '983d29aa4778bca5bcc7b952a1c14b8d', false, '""',     NULL),
      ('public.meta_ingerir_evento(text,text,jsonb)',                    '035acc34b44496899d0752e21a2b6f12', false, '""',     NULL),
      ('public.guardar_perfil_conversacion_meta(uuid,text,text)',        '21139780949ddc82b32423566854ac20', true,  '""',     'authenticated'),
      ('public.terminar_conexion_de_red(uuid,text,text)',                '01019118f98b34985de0de88a3f7679b', true,  '""',     'service_role'),
      ('public.desconectar_mi_red(text,uuid)',                           'db7d374133f5f7a9e858d0ce4ad030a0', true,  '""',     'authenticated'),
      ('public.eliminar_canal_meta(uuid)',                               '9d81d714b15fa4a94888e396bed19688', true,  '""',     'authenticated'),
      ('public.eliminar_canal_whatsapp(uuid)',                           '5d16efa87ab69883bc6de99c8f6339e9', true,  '""',     'authenticated'),
      ('public.delete_user_data(uuid)',                                  'c781d3c2d1be96fb91e03a1f4947813e', true,  'public', 'service_role')
    ) t(funcion, cuerpo, definer, ruta, rol)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                    WHERE p.oid = to_regprocedure(v.funcion) AND p.prosecdef = v.definer
                      AND md5(replace(p.prosrc, chr(13), '')) = v.cuerpo AND p.proconfig @> ARRAY['search_path=' || v.ruta]
                      AND p.proowner = (SELECT c.relowner FROM pg_catalog.pg_class c WHERE c.oid = 'public.canales_whatsapp'::regclass)) THEN
      RAISE EXCEPTION '%: no quedo como se esperaba', v.funcion;
    END IF;
    IF v.rol IS NOT NULL AND NOT has_function_privilege(v.rol, v.funcion, 'EXECUTE') THEN
      RAISE EXCEPTION '%: % ya no la puede llamar', v.funcion, v.rol;
    END IF;
    FOREACH v_rol IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      -- El webhook llega sin sesion y quien decide es la firma de Meta.
      CONTINUE WHEN v.rol = 'anon' OR v_rol = v.rol;
      IF has_function_privilege(v_rol, v.funcion, 'EXECUTE') THEN
        RAISE EXCEPTION '%: permisos inesperados para %', v.funcion, v_rol;
      END IF;
    END LOOP;
  END LOOP;

  -- Fuera de quien las creo, nadie tiene nada en el esquema, en sus tablas ni en sus funciones.
  IF EXISTS (SELECT 1 FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) r WHERE has_schema_privilege(r, 'redes_privadas', 'USAGE'))
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_class c, aclexplode(c.relacl) a
                 WHERE c.relnamespace = 'redes_privadas'::regnamespace AND a.grantee <> c.relowner)
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                 WHERE p.pronamespace = 'redes_privadas'::regnamespace AND a.grantee <> p.proowner) THEN
    RAISE EXCEPTION 'redes_privadas: permisos inesperados';
  END IF;
  -- Por si una funcion nueva se queda fuera de la lista de arriba.
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
              WHERE p.prosrc LIKE '%redes_privadas%' AND has_function_privilege('anon', p.oid, 'EXECUTE')) THEN
    RAISE EXCEPTION 'redes_privadas: se llega sin sesion por alguna funcion';
  END IF;
  IF (SELECT count(*) FROM cron.job j
       WHERE j.jobname = 'limpiar-mis-redes' AND j.schedule = '*/5 9 * * *'
         AND j.command = 'SELECT redes_privadas.limpiar_mis_redes()') <> 1 THEN
    RAISE EXCEPTION 'la tarea limpiar-mis-redes no quedo programada una sola vez';
  END IF;
END
$verify$;

NOTIFY pgrst, 'reload schema';
