-- Bandeja de WhatsApp: lo que el negocio contesta desde su telefono, lo que se edita y
-- lo que se elimina.
--
-- Va DESPUES de 20261227000700_whatsapp_sin_numero.sql.
--
--   1. Quien conserva la app WhatsApp Business contesta tambien desde ahi, y Meta lo
--      avisa en el campo smb_message_echoes. Esa respuesta sale en la conversacion una
--      sola vez y como propia, con enviado_por vacio. No abre la ventana de 24 horas ni
--      deja nada sin leer.
--      Lo que mando VICINO se reconoce por su wamid, nunca por el texto: dos respuestas
--      iguales son dos mensajes.
--      Un celular de Mexico es la misma persona con el 1 o sin el (521 o 52).
--   2. Una edicion cambia el texto y se anota en editado_at. Un mensaje eliminado se
--      queda sin texto, con eliminado_at. Cada quien cambia solo lo suyo: el cliente, lo
--      que escribio; el negocio, lo que mando.
--      El orden de llegada no importa. Si una edicion llega antes que su mensaje, entra
--      ella como el mensaje; si llega antes que se elimino, queda su hueco. El original
--      que llega tarde solo pone su hora.
--      Lo que decia antes tampoco se queda en eventos_webhook_whatsapp.
--   3. Cada evento va por separado. Un campo que no conocemos se cuenta en 'ignorados'
--      y un evento con datos que la base no admite, en 'fallidos': los demas del mismo
--      aviso entran igual.
--   4. El freno de 30 respuestas por minuto cuenta solo las que salen de VICINO.
--
-- Firmas y permisos no cambian. La web de antes funciona con esto y la nueva funciona
-- sin esto: el orden da igual.
-- Aplicarla no borra nada. Los DELETE son de dos funciones: el estado que ya se aplico
-- (como hasta ahora) y el envio pendiente que resulta estar ya en la conversacion.
-- Regreso: docs/rollback/20261227000800_whatsapp_telefono_y_ediciones_rollback.sql
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Las pruebas: scripts/test-whatsapp-telefono-sql.ts y el arnes de la bandeja
-- (scripts/sql/arnes-bandeja-whatsapp).

SET LOCAL lock_timeout = '5s';

-- Los tres cuerpos que se reemplazan tienen que ser los conocidos, o ya los de aqui.
DO $freno$
DECLARE
  v     RECORD;
  v_md5 TEXT;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('public.ingerir_webhook_whatsapp(text,text)',              'bc1e179c64476b92c8bb2de1d20db366', 'a04cd3a10af6ae84425d0b1d1ce52543'),
      ('public.preparar_envio_whatsapp(uuid,text)',               '1e5c5a703720d33fec140df880ec1a44', '40d41be06f381e83c3f6e4c52a18ec0c'),
      ('public.cerrar_envio_whatsapp(uuid,text,integer,text)',    '1d2da93a940f17fbf23407525b5125ca', 'edcb941019f4371719c3b22377f62fd7')
    ) t(funcion, vigente, nueva)
  LOOP
    v_md5 := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
               WHERE p.oid = to_regprocedure(v.funcion));
    IF v_md5 IS DISTINCT FROM v.vigente AND v_md5 IS DISTINCT FROM v.nueva THEN
      RAISE EXCEPTION 'whatsapp: % no es la conocida (md5 %). No se aplica nada.', v.funcion, coalesce(v_md5, 'no existe');
    END IF;
  END LOOP;
END
$freno$;

-- ---------------------------------------------------------------------------
-- 1. El mensaje: editado, eliminado o tal como se mando.
-- ---------------------------------------------------------------------------

ALTER TABLE public.mensajes_whatsapp
  ADD COLUMN IF NOT EXISTS editado_at   TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS eliminado_at TIMESTAMPTZ CHECK (eliminado_at IS NULL OR texto IS NULL);

COMMENT ON TABLE public.mensajes_whatsapp IS
  'Mensajes de WhatsApp de una conversacion. Entrantes: los escribe el webhook. Salientes: preparar_envio (pendiente) y cerrar_envio (enviado/fallido), o el webhook si se mandaron desde el telefono del negocio (enviado_por vacio); los estados entregado/leido llegan por webhook. Sin adjuntos. Se purga a los 180 dias (job purgar-mensajes-whatsapp).';
COMMENT ON COLUMN public.mensajes_whatsapp.editado_at IS
  'Hora de la ultima edicion segun WhatsApp. El texto es el de esa edicion; el anterior no se guarda.';
COMMENT ON COLUMN public.mensajes_whatsapp.eliminado_at IS
  'Hora en que quien lo mando lo elimino para todos. Queda la fila, sin texto y con tipo unknown.';
COMMENT ON TABLE public.eventos_webhook_whatsapp IS
  'Cada aviso de Meta ya verificado, tal cual llego, con el resumen de lo que produjo. Solo para idempotencia y depuracion; ningun rol de cliente lo lee. El que no dejo nada, o trae un mensaje que despues se edito o se elimino, se queda sin contenido. Se purga a los 7 dias (job purgar-eventos-webhook-whatsapp).';

-- ---------------------------------------------------------------------------
-- 2. Ayudantes. Solo los llaman el webhook y cerrar_envio_whatsapp, con el candado puesto.
-- ---------------------------------------------------------------------------

-- Lo que se conserva de un aviso sin contenido: para que numeros era.
CREATE OR REPLACE FUNCTION public.whatsapp_aviso_recortado(p_cuerpo JSONB)
RETURNS JSONB
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT jsonb_build_object('object', p_cuerpo->>'object', 'redactado', true, 'phone_number_ids', coalesce(
    (SELECT jsonb_agg(DISTINCT n)
       FROM jsonb_path_query(p_cuerpo, '$.entry[*].changes[*].value.metadata.phone_number_id') AS t(n)
      WHERE n #>> '{}' ~ '^[0-9]{5,32}$'), '[]'));
$$;

-- La lista ensena el ultimo mensaje. Cuando cambia uno que ya estaba, se vuelve a mirar
-- cual es y que dice. Con p_entrante_at, ademas cuenta como mensaje del cliente.
-- Un aviso de cambio de numero o de cuenta (system con texto) no es un mensaje.
CREATE OR REPLACE FUNCTION public.whatsapp_refrescar_conversacion(
  p_conversacion_id UUID,
  p_entrante_at     TIMESTAMPTZ DEFAULT NULL
)
RETURNS VOID
LANGUAGE sql
SET search_path = ''
AS $$
  UPDATE public.conversaciones_whatsapp c
     SET ultimo_mensaje_texto = CASE WHEN m.eliminado_at IS NULL THEN left(coalesce(m.texto, '[' || m.tipo || ']'), 160)
                                     ELSE E'Se elimin\u00f3 este mensaje' END,
         ultimo_mensaje_at    = m.marca_tiempo,
         ultimo_entrante_at   = GREATEST(c.ultimo_entrante_at, p_entrante_at),
         no_leidos            = c.no_leidos + (p_entrante_at IS NOT NULL)::integer,
         updated_at           = now()
    FROM (
      SELECT texto, tipo, marca_tiempo, eliminado_at
        FROM public.mensajes_whatsapp
       WHERE conversacion_id = p_conversacion_id
         AND estado NOT IN ('pendiente', 'fallido')
         AND NOT (tipo = 'system' AND texto IS NOT NULL)
       ORDER BY marca_tiempo DESC, created_at DESC
       LIMIT 1
    ) m
   WHERE c.id = p_conversacion_id;
$$;

-- Un envio de VICINO que sigue pendiente puede estar ya en la conversacion: Meta lo
-- aviso por el telefono del negocio antes de que se cerrara. Se queda ese, con quien lo
-- mando y su hora, y el pendiente sobra. TRUE si fue asi.
CREATE OR REPLACE FUNCTION public.whatsapp_juntar_envio(p_pendiente UUID, p_wamid TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  UPDATE public.mensajes_whatsapp e
     SET enviado_por = p.enviado_por, marca_tiempo = p.marca_tiempo
    FROM public.mensajes_whatsapp p
   WHERE p.id = p_pendiente AND p.direccion = 'saliente' AND p.estado = 'pendiente'
     AND e.wamid = p_wamid AND e.direccion = 'saliente' AND e.enviado_por IS NULL
     AND e.negocio_id = p.negocio_id;
  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  DELETE FROM public.mensajes_whatsapp WHERE id = p_pendiente;
  RETURN TRUE;
END;
$$;

-- Un mensaje, una edicion o un retiro: del cliente (messages) o, con p_sale, del
-- telefono del negocio (message_echoes). Devuelve en que cuenta del resumen va, o NULL
-- si ya se sabia.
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
    -- ponerle su hora; y el hueco de un retiro todavia no contaba como mensaje.
    UPDATE public.mensajes_whatsapp
       SET marca_tiempo = v_momento
     WHERE id = v_ya.id
       AND marca_tiempo > v_momento
       AND (editado_at IS NOT NULL OR eliminado_at IS NOT NULL);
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
  -- el cliente.
  UPDATE public.conversaciones_whatsapp
     SET nombre_perfil        = coalesce(v_contacto.nombre, nombre_perfil),
         usuario_perfil       = coalesce(v_contacto.usuario, usuario_perfil),
         ultimo_mensaje_texto = CASE WHEN ultimo_mensaje_at > v_momento THEN ultimo_mensaje_texto
                                     WHEN v_retira THEN E'Se elimin\u00f3 este mensaje'
                                     ELSE left(coalesce(v_texto, '[' || v_tipo || ']'), 160) END,
         ultimo_mensaje_at    = GREATEST(ultimo_mensaje_at, v_momento),
         ultimo_entrante_at   = CASE WHEN p_sale OR v_retira THEN ultimo_entrante_at
                                     ELSE GREATEST(ultimo_entrante_at, v_momento) END,
         no_leidos            = no_leidos + (NOT p_sale AND NOT v_retira)::integer,
         updated_at           = now()
   WHERE id = v_conv_id;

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

-- Un estado de lo que mando el negocio (statuses). Devuelve en que cuenta del resumen
-- va, o NULL si el mensaje ya iba en ese estado o en uno posterior.
CREATE OR REPLACE FUNCTION public.whatsapp_ingerir_estado(
  p_canal_id   UUID,
  p_negocio_id UUID,
  p_st         JSONB
)
RETURNS TEXT
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_wamid      TEXT := p_st->>'id';
  v_estado     TEXT := CASE p_st->>'status'
                         WHEN 'sent'      THEN 'enviado'
                         WHEN 'delivered' THEN 'entregado'
                         WHEN 'read'      THEN 'leido'
                         WHEN 'failed'    THEN 'fallido'
                       END;
  v_de         TEXT := substring(p_st->>'recipient_id' FROM '^[1-9][0-9]{6,15}$');
  v_bsuid      TEXT := substring(p_st->>'recipient_user_id' FROM '^[A-Z]{2}\.(?:ENT\.)?[A-Za-z0-9]{1,128}$');
  -- Con el envio mandamos el id del mensaje y Meta lo repite aqui.
  v_propio     UUID := substring(p_st->>'biz_opaque_callback_data' FROM '^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$');
  v_codigo_txt TEXT := p_st->'errors'->0->>'code';
  v_codigo     INTEGER;
  v_detalle    TEXT;
  v_envio      RECORD;
BEGIN
  IF v_estado IS NULL OR v_wamid IS NULL OR v_wamid !~ '^[A-Za-z0-9._+/=-]{10,200}$' THEN
    RETURN 'ignorados';
  END IF;

  -- El estado de un envio a un numero dice tambien el identificador de esa persona: si
  -- su conversacion aun no lo tiene, se le anota.
  IF v_bsuid IS NOT NULL AND EXISTS (SELECT 1 FROM public.conversaciones_whatsapp
                                      WHERE canal_id = p_canal_id AND wa_id = v_de AND bsuid IS NULL) THEN
    PERFORM public.whatsapp_conversacion_de(p_canal_id, p_negocio_id, v_de, v_bsuid,
      public.whatsapp_momento(p_st->>'timestamp'));
  END IF;

  IF v_estado = 'fallido' THEN
    v_codigo  := CASE WHEN v_codigo_txt ~ '^[0-9]{1,9}$' THEN v_codigo_txt::integer END;
    v_detalle := left(btrim(coalesce(p_st->'errors'->0->>'title', '') || ' ' ||
                            coalesce(p_st->'errors'->0->'error_data'->>'details', '')), 500);
  END IF;

  PERFORM public.whatsapp_juntar_envio(v_propio, v_wamid);

  UPDATE public.mensajes_whatsapp m
     SET estado        = v_estado,
         error_codigo  = CASE WHEN v_estado = 'fallido' THEN v_codigo ELSE m.error_codigo END,
         error_detalle = CASE WHEN v_estado = 'fallido' THEN v_detalle ELSE m.error_detalle END
   WHERE m.wamid = v_wamid
     AND m.direccion = 'saliente'
     AND m.negocio_id = p_negocio_id
     AND public.whatsapp_rango_estado(v_estado) > public.whatsapp_rango_estado(m.estado);
  IF FOUND THEN
    RETURN 'estados';
  ELSIF EXISTS (SELECT 1 FROM public.mensajes_whatsapp WHERE wamid = v_wamid) THEN
    RETURN NULL;
  END IF;

  -- Todavia no hay fila con ese wamid: Meta no nos lo dio a tiempo, o este estado le
  -- gano a cerrar_envio_whatsapp. Si nuestro mensaje sigue pendiente, se cierra con el.
  UPDATE public.mensajes_whatsapp m
     SET wamid = v_wamid, estado = v_estado, error_codigo = v_codigo, error_detalle = v_detalle
   WHERE m.id = v_propio
     AND m.direccion = 'saliente'
     AND m.estado = 'pendiente'
     AND m.negocio_id = p_negocio_id
  RETURNING m.conversacion_id, m.texto, m.marca_tiempo INTO v_envio;

  IF FOUND THEN
    -- Con la hora en que se mando, no la de ahora: Meta puede tardar en avisar y el
    -- cliente pudo escribir despues.
    IF v_estado <> 'fallido' THEN
      UPDATE public.conversaciones_whatsapp
         SET ultimo_mensaje_texto = CASE WHEN ultimo_mensaje_at IS NULL OR v_envio.marca_tiempo >= ultimo_mensaje_at
                                         THEN left(v_envio.texto, 160) ELSE ultimo_mensaje_texto END,
             ultimo_mensaje_at    = GREATEST(ultimo_mensaje_at, v_envio.marca_tiempo),
             updated_at           = now()
       WHERE id = v_envio.conversacion_id;
    END IF;
    RETURN 'estados';
  END IF;

  -- Sin nuestro identificador: se guarda el de mayor rango para que lo aplique
  -- cerrar_envio_whatsapp o el aviso de lo que se mando desde el telefono.
  INSERT INTO public.estados_huerfanos_whatsapp (wamid, negocio_id, estado, error_codigo, error_detalle)
  VALUES (v_wamid, p_negocio_id, v_estado, v_codigo, v_detalle)
  ON CONFLICT (wamid) DO UPDATE
     SET estado        = EXCLUDED.estado,
         error_codigo  = EXCLUDED.error_codigo,
         error_detalle = EXCLUDED.error_detalle,
         recibido_at   = now()
   WHERE public.whatsapp_rango_estado(EXCLUDED.estado) > public.whatsapp_rango_estado(public.estados_huerfanos_whatsapp.estado);
  RETURN 'estados_sin_mensaje';
END;
$$;

REVOKE ALL ON FUNCTION public.whatsapp_aviso_recortado(JSONB)                                FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.whatsapp_refrescar_conversacion(UUID, TIMESTAMPTZ)             FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.whatsapp_juntar_envio(UUID, TEXT)                              FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.whatsapp_ingerir_mensaje(UUID, UUID, JSONB, JSONB, BOOLEAN)    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.whatsapp_ingerir_estado(UUID, UUID, JSONB)                     FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. El webhook. La firma, el cuerpo y la huella son iguales a 20261227000700.
-- ---------------------------------------------------------------------------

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
      SELECT id, negocio_id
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
  -- hace falta para depurar "no me llegan mensajes".
  UPDATE public.eventos_webhook_whatsapp
     SET resultado = v_resultado,
         cuerpo    = CASE WHEN v_cuentas && ARRAY['nuevos', 'ecos', 'editados', 'eliminados', 'estados', 'estados_sin_mensaje', 'fallidos']
                          THEN cuerpo ELSE public.whatsapp_aviso_recortado(v_cuerpo) END
   WHERE id = v_evento_id;

  RETURN v_resultado;
END;
$$;

-- ---------------------------------------------------------------------------
-- 4. Contestar. Lo demas de los dos cuerpos es igual a 20261227000700 y a
--    20261222003000.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.preparar_envio_whatsapp(
  p_conversacion_id UUID,
  p_texto           TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid    UUID := auth.uid();
  v_texto  TEXT := btrim(p_texto);
  v_conv   RECORD;
  v_ritmo  INTEGER;
  v_msg_id UUID;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION E'Necesitas iniciar sesi\u00f3n.' USING ERRCODE = '42501';
  END IF;

  -- 55000 y no 42501: la bandeja lee 42501 como falta de sesion.
  IF (SELECT vicino_guard.cuenta_suspendida()) THEN
    RAISE EXCEPTION E'Tu cuenta est\u00e1 suspendida.' USING ERRCODE = '55000';
  END IF;

  IF p_conversacion_id IS NULL THEN
    RAISE EXCEPTION E'Falta la conversaci\u00f3n.' USING ERRCODE = '22023';
  END IF;

  IF v_texto IS NULL OR char_length(v_texto) < 1 OR char_length(v_texto) > 4096 THEN
    RAISE EXCEPTION 'El mensaje debe tener entre 1 y 4096 caracteres.' USING ERRCODE = '22023';
  END IF;

  -- Si se junto con otra de la misma persona, se contesta en la que quedo.
  SELECT c.id, c.wa_id, c.bsuid, c.ultimo_entrante_at, k.phone_number_id, k.estado AS canal_estado
    INTO v_conv
    FROM public.conversaciones_whatsapp c
    JOIN public.canales_whatsapp k ON k.id = c.canal_id
   WHERE c.id = (SELECT coalesce(o.unida_a, o.id)
                   FROM public.conversaciones_whatsapp o
                  WHERE o.id = p_conversacion_id AND o.negocio_id = v_uid)
     AND c.negocio_id = v_uid
     AND c.unida_a IS NULL
   FOR UPDATE OF c;

  IF NOT FOUND THEN
    RAISE EXCEPTION E'No se encontr\u00f3 la conversaci\u00f3n.' USING ERRCODE = 'P0002';
  END IF;

  IF v_conv.canal_estado <> 'activo' THEN
    RAISE EXCEPTION E'Tu n\u00famero de WhatsApp est\u00e1 pausado. Pide al equipo de VICINO que lo reactive.'
      USING ERRCODE = '55000';
  END IF;

  -- Regla de WhatsApp, no nuestra: fuera de las 24 h desde el ultimo mensaje
  -- del cliente solo se pueden mandar plantillas aprobadas, y en el piloto
  -- no hay plantillas.
  IF v_conv.ultimo_entrante_at IS NULL OR v_conv.ultimo_entrante_at < now() - interval '24 hours' THEN
    RAISE EXCEPTION E'La ventana de 24 horas cerr\u00f3: WhatsApp solo permite responder dentro de las 24 horas siguientes al \u00faltimo mensaje del cliente. Espera a que te vuelva a escribir.'
      USING ERRCODE = '55000';
  END IF;

  -- Ritmo por negocio, ademas del freno por usuario de la Server Action: la
  -- llave anon es publica y el RPC se puede llamar sin pasar por la app. Lo que
  -- se contesta desde el telefono (enviado_por vacio) no cuenta.
  SELECT count(*)
    INTO v_ritmo
    FROM public.mensajes_whatsapp
   WHERE negocio_id = v_uid
     AND direccion = 'saliente'
     AND enviado_por IS NOT NULL
     AND created_at > now() - interval '1 minute';

  IF v_ritmo >= 30 THEN
    RAISE EXCEPTION E'Est\u00e1s enviando demasiados mensajes seguidos. Espera un momento.'
      USING ERRCODE = '55000';
  END IF;

  INSERT INTO public.mensajes_whatsapp
    (conversacion_id, negocio_id, direccion, tipo, texto, estado, enviado_por, marca_tiempo)
  VALUES
    (v_conv.id, v_uid, 'saliente', 'text', v_texto, 'pendiente', v_uid, now())
  RETURNING id INTO v_msg_id;

  -- Se manda al numero si lo hay y, si no, al identificador. Nunca van los dos.
  RETURN jsonb_build_object(
    'mensaje_id',      v_msg_id,
    'phone_number_id', v_conv.phone_number_id,
    'wa_id',           v_conv.wa_id,
    'bsuid',           CASE WHEN v_conv.wa_id IS NULL THEN v_conv.bsuid END,
    'texto',           v_texto
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.cerrar_envio_whatsapp(
  p_mensaje_id    UUID,
  p_wamid         TEXT DEFAULT NULL,
  p_error_codigo  INTEGER DEFAULT NULL,
  p_error_detalle TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid      UUID := auth.uid();
  v_wamid    TEXT := NULLIF(btrim(p_wamid), '');
  v_msg      RECORD;
  v_huerfano RECORD;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION E'Necesitas iniciar sesi\u00f3n.' USING ERRCODE = '42501';
  END IF;

  IF v_wamid IS NOT NULL AND v_wamid !~ '^[A-Za-z0-9._+/=-]{10,200}$' THEN
    RAISE EXCEPTION E'Identificador de mensaje inv\u00e1lido.' USING ERRCODE = '22023';
  END IF;

  -- El candado del webhook: un estado que llega a la vez espera a que el wamid
  -- este guardado, o llega antes y se aplica aqui abajo.
  PERFORM pg_advisory_xact_lock(hashtext('whatsapp:webhook'));

  SELECT id, conversacion_id, texto
    INTO v_msg
    FROM public.mensajes_whatsapp
   WHERE id = p_mensaje_id
     AND negocio_id = v_uid
     AND direccion = 'saliente'
     AND estado = 'pendiente'
   FOR UPDATE;

  IF NOT FOUND THEN
    -- Ya cerrado (o no es suyo): no hay nada que hacer y no se dice cual.
    RETURN FALSE;
  END IF;

  IF v_wamid IS NOT NULL THEN
    -- Meta ya lo aviso por el telefono del negocio: esta en la conversacion.
    IF public.whatsapp_juntar_envio(v_msg.id, v_wamid) THEN
      RETURN TRUE;
    END IF;

    UPDATE public.mensajes_whatsapp
       SET estado = 'enviado', wamid = v_wamid, error_codigo = NULL, error_detalle = NULL
     WHERE id = v_msg.id;

    -- Si un estado de Meta llego antes que este cierre (carrera habitual con
    -- 'sent' y 'delivered'), se aplica ahora y se consume.
    SELECT estado, error_codigo, error_detalle
      INTO v_huerfano
      FROM public.estados_huerfanos_whatsapp
     WHERE wamid = v_wamid
       AND negocio_id = v_uid;

    IF FOUND THEN
      IF public.whatsapp_rango_estado(v_huerfano.estado) > public.whatsapp_rango_estado('enviado') THEN
        UPDATE public.mensajes_whatsapp
           SET estado        = v_huerfano.estado,
               error_codigo  = v_huerfano.error_codigo,
               error_detalle = v_huerfano.error_detalle
         WHERE id = v_msg.id;
      END IF;
      DELETE FROM public.estados_huerfanos_whatsapp WHERE wamid = v_wamid;
    END IF;

    UPDATE public.conversaciones_whatsapp
       SET ultimo_mensaje_texto = CASE WHEN ultimo_mensaje_at IS NULL OR now() >= ultimo_mensaje_at
                                       THEN left(v_msg.texto, 160) ELSE ultimo_mensaje_texto END,
           ultimo_mensaje_at    = GREATEST(ultimo_mensaje_at, now()),
           updated_at           = now()
     WHERE id = v_msg.conversacion_id;
  ELSE
    UPDATE public.mensajes_whatsapp
       SET estado        = 'fallido',
           error_codigo  = p_error_codigo,
           error_detalle = left(NULLIF(btrim(p_error_detalle), ''), 500)
     WHERE id = v_msg.id;
  END IF;

  RETURN TRUE;
END;
$$;

DO $verify$
DECLARE
  v_funcion REGPROCEDURE;
  v_rol     TEXT;
BEGIN
  FOR v_funcion IN SELECT p.oid::regprocedure FROM pg_catalog.pg_proc p
                    WHERE p.pronamespace = 'public'::regnamespace
                      AND p.proname IN ('whatsapp_aviso_recortado', 'whatsapp_refrescar_conversacion',
                                        'whatsapp_juntar_envio', 'whatsapp_ingerir_mensaje',
                                        'whatsapp_ingerir_estado') LOOP
    FOREACH v_rol IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF has_function_privilege(v_rol, v_funcion, 'EXECUTE') THEN
        RAISE EXCEPTION '% puede llamar a %', v_rol, v_funcion;
      END IF;
    END LOOP;
  END LOOP;
  FOREACH v_funcion IN ARRAY ARRAY['public.preparar_envio_whatsapp(uuid,text)',
                                   'public.cerrar_envio_whatsapp(uuid,text,integer,text)']::regprocedure[] LOOP
    IF has_function_privilege('anon', v_funcion, 'EXECUTE')
       OR NOT has_function_privilege('authenticated', v_funcion, 'EXECUTE') THEN
      RAISE EXCEPTION 'cambiaron los permisos de %', v_funcion;
    END IF;
  END LOOP;
  IF NOT has_function_privilege('anon', 'public.ingerir_webhook_whatsapp(text,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'cambiaron los permisos del webhook';
  END IF;
END
$verify$;
