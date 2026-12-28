-- Reversion de 20261231001100_borrar_en_las_redes.sql.
--
-- Primero se publica una web que no ofrezca borrar ni quitar una cuenta: sin estas funciones, contestan un error.
--
-- Devuelve las once funciones a como estaban y quita la tarea y las siete nuevas. Lo que ya se borro no regresa. Desde aqui:
--
--   * lo que Meta repita de una conversacion borrada vuelve a entrar;
--   * una cuenta desconectada se queda apartada, y las solicitudes de borrado se quedan sin terminar;
--   * un WhatsApp vuelve a guardar lo que Meta entregue tarde, de antes de que su tienda lo conectara;
--   * al quitar un WhatsApp, sus avisos guardados se quedan con lo que traian hasta cumplir 7 dias.
--
-- Borra las conversaciones vacias: no dicen nada, y la web de antes las ensenaria en la lista. Las columnas borrada_hasta y
-- conectada_at se quedan con sus fechas; si se vuelve a aplicar la migracion, siguen valiendo.
--
-- Va antes que las de 20261231000600, 20261229000300, 20261228001000, 20261228000000, 20261227000800, 20261227000700,
-- 20261223233000, 20261223160000 y 20261222235500.
-- Se corre a mano como postgres, entera. Se puede correr dos veces.

BEGIN;

SET LOCAL lock_timeout = '5s';

-- Si alguna cambio despues, devolverla a como estaba se llevaria ese cambio.
DO $antes$
DECLARE
  v     RECORD;
  v_md5 TEXT;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('public.whatsapp_unir_conversaciones(uuid,uuid)',                 'f29cae17fc4bd787796790da27b6db33', 'e2a310155b1d00585b6b7771ddf5a03a'),
      ('public.whatsapp_ingerir_mensaje(uuid,uuid,jsonb,jsonb,boolean)', '225f52679f7fe28d77b2f6ecea8cacdc', '0c74aed278c3f73b4667ecb5c291cae1'),
      ('public.ingerir_webhook_whatsapp(text,text)',                     'd5d188ded0c6f9d53fe0e6300d17e6d4', '58f80accb3c8714025471ead2a1ad0dd'),
      ('public.meta_anotar_saliente(uuid,text,text,text,timestamptz)',   '983d29aa4778bca5bcc7b952a1c14b8d', 'cfc90e3fc8cda6b3b626cbc54013bf1c'),
      ('public.meta_ingerir_evento(text,text,jsonb)',                    '035acc34b44496899d0752e21a2b6f12', 'd6fbc5cfb56ee1174b2f294d8d7d8132'),
      ('public.guardar_perfil_conversacion_meta(uuid,text,text)',        '21139780949ddc82b32423566854ac20', 'b3d032c3e0fd9e6a8b705316645d02be'),
      ('public.terminar_conexion_de_red(uuid,text,text)',                '01019118f98b34985de0de88a3f7679b', 'b69f90b22b23df9db31c3d66b6eb9d8c'),
      ('public.desconectar_mi_red(text,uuid)',                           'db7d374133f5f7a9e858d0ce4ad030a0', '75b6f0a2f55419825d558d015038643b'),
      ('public.eliminar_canal_meta(uuid)',                               '9d81d714b15fa4a94888e396bed19688', 'f48cbf3dc4a96ee37b1eb72096815ab7'),
      ('public.eliminar_canal_whatsapp(uuid)',                           '5d16efa87ab69883bc6de99c8f6339e9', 'ba3095c9f3bdce09a03d82ee043b834a'),
      ('public.delete_user_data(uuid)',                                  'c781d3c2d1be96fb91e03a1f4947813e', '49d4b3a6877eec55dbda3421277a56db')
    ) t(funcion, vigente, anterior)
  LOOP
    v_md5 := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure(v.funcion));
    IF v_md5 IS DISTINCT FROM v.vigente AND v_md5 IS DISTINCT FROM v.anterior THEN
      RAISE EXCEPTION 'El cuerpo vivo de % no es el que dejo la migracion (md5 %). No se revierte nada.', v.funcion, coalesce(v_md5, 'no esta');
    END IF;
  END LOOP;
END
$antes$;

DO $cron$
BEGIN
  IF to_regclass('cron.job') IS NOT NULL AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'limpiar-mis-redes') THEN
    PERFORM cron.unschedule('limpiar-mis-redes');
  END IF;
END
$cron$;

DROP FUNCTION IF EXISTS public.borrar_mensaje_de_red(text, uuid);
DROP FUNCTION IF EXISTS public.borrar_conversacion_de_red(text, uuid, timestamptz);
DROP FUNCTION IF EXISTS public.quitar_mi_red(text, uuid);
DROP FUNCTION IF EXISTS redes_privadas.limpiar_mis_redes(integer);
DROP FUNCTION IF EXISTS redes_privadas.quitar_canal(text, uuid, integer);
DROP FUNCTION IF EXISTS redes_privadas.vaciar_conversacion(text, uuid, timestamptz);
DROP FUNCTION IF EXISTS redes_privadas.vaciar_avisos(uuid, timestamptz, text[]);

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
         no_leidos = 0, updated_at = now()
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
      SELECT id, negocio_id, conexion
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
          -- Un numero que su tienda solto cuenta como uno que nadie conecto. Pero lo que alguien
          -- retira se retira tambien aqui.
          IF v_canal.conexion = 'desconectada'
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
  -- de hace horas no se da por enviado porque hoy se escriba lo mismo.
  UPDATE public.mensajes_meta
     SET mid = p_mid, estado = 'enviado'
   WHERE id = (
     SELECT id
       FROM public.mensajes_meta
      WHERE conversacion_id = p_conversacion_id
        AND estado = 'pendiente'
        AND texto = p_texto
        AND marca_tiempo BETWEEN p_momento - interval '10 minutes' AND p_momento + interval '2 minutes'
      ORDER BY marca_tiempo, created_at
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

  SELECT id
    INTO v_conv_id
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

    IF v_conv_id IS NULL OR v_hasta IS NULL THEN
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

  IF v_conv_id IS NULL THEN
    INSERT INTO public.conversaciones_meta (canal_id, negocio_id, plataforma, contacto_id)
    VALUES (v_canal.id, v_canal.negocio_id, p_plataforma, v_contacto)
    RETURNING id INTO v_conv_id;
  END IF;

  -- La fila se queda aunque el mensaje no hubiera llegado: si el borrado gana la
  -- carrera, el texto que llegue despues ya no se guarda.
  IF v_tipo = 'deleted' THEN
    INSERT INTO public.mensajes_meta (conversacion_id, negocio_id, direccion, mid, tipo, estado, marca_tiempo)
    VALUES (v_conv_id, v_canal.negocio_id,
            CASE WHEN v_sale THEN 'saliente' ELSE 'entrante' END, v_mid, 'deleted',
            CASE WHEN v_sale THEN 'enviado' ELSE 'recibido' END, v_momento)
    ON CONFLICT (conversacion_id, mid) DO UPDATE SET tipo = 'deleted', texto = NULL;
    PERFORM public.meta_refrescar_conversacion(v_conv_id);
    RETURN 'eliminados';
  END IF;

  IF v_sale THEN
    RETURN CASE WHEN public.meta_anotar_saliente(v_conv_id, v_mid, v_tipo, v_texto, v_momento)
                THEN 'ecos' ELSE 'ignorados' END;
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

  UPDATE public.conversaciones_meta
     SET nombre_perfil        = coalesce(left(public.meta_texto(p_nombre), 128), nombre_perfil),
         usuario_perfil       = CASE WHEN p_usuario ~ '^[A-Za-z0-9._]{1,64}$' THEN p_usuario ELSE usuario_perfil END,
         perfil_consultado_at = now()
   WHERE id = p_conversacion_id
     AND negocio_id = v_uid;

  RETURN FOUND;
END;
$$;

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

  -- ON CONFLICT no toca `estado`: si el equipo lo pauso, reconectar no quita la pausa.
  IF v_int.red = 'whatsapp' THEN
    BEGIN
      INSERT INTO public.canales_whatsapp AS c
             (negocio_id, phone_number_id, waba_id, numero_mostrado, conectado_por, origen, conexion, conexion_at, convive_con_telefono)
      VALUES (p_negocio_id, p_cuenta_id, v_op->>'waba_id',
              CASE WHEN v_nombre ~ '^\+?[0-9][0-9 ()-]{5,23}$' THEN v_nombre END,
              p_negocio_id, 'vendedor', 'conectando', now(), coalesce((v_op->>'convive')::boolean, false))
      ON CONFLICT (phone_number_id) DO UPDATE
         SET waba_id = EXCLUDED.waba_id,
             numero_mostrado = coalesce(EXCLUDED.numero_mostrado, c.numero_mostrado),
             conectado_por = EXCLUDED.conectado_por, origen = 'vendedor', conexion = 'conectando',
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
      -- conectada_at solo se mueve si la habia soltado: si la tenia, lo que Meta entregue tarde sigue siendo suyo.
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
  IF p_red = 'whatsapp' THEN
    UPDATE public.canales_whatsapp SET conexion = 'desconectada', conexion_at = now()
     WHERE id = p_canal_id AND negocio_id = v_uid AND origen = 'vendedor';
  ELSE
    UPDATE public.canales_meta SET conexion = 'desconectada', conexion_at = now()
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

-- A la baja de una cuenta se le quita lo que se le agrego; lo demas queda como este. Sin contar los finales de linea.
DO $baja$
BEGIN
  EXECUTE replace(replace(pg_catalog.pg_get_functiondef('public.delete_user_data(uuid)'::regprocedure), chr(13), ''),
                  replace($nuevo$-- Avisos guardados de su WhatsApp (20261231001100): se vacian.
  IF EXISTS (SELECT 1 FROM public.canales_whatsapp WHERE negocio_id = target_user_id) THEN
    PERFORM pg_advisory_xact_lock(hashtext('whatsapp:webhook'));
    SELECT coalesce(sum(redes_privadas.vaciar_avisos(id)), 0) INTO cnt
      FROM public.canales_whatsapp WHERE negocio_id = target_user_id;
    deleted_summary := deleted_summary || jsonb_build_object('whatsapp_avisos_vaciados', cnt);
  END IF;

  $nuevo$, chr(13), ''), '');
  IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_catalog.pg_proc WHERE oid = 'public.delete_user_data(uuid)'::regprocedure)
     <> '49d4b3a6877eec55dbda3421277a56db' THEN
    RAISE EXCEPTION 'delete_user_data no regreso a como estaba.';
  END IF;
END
$baja$;

DELETE FROM public.conversaciones_whatsapp WHERE borrada_hasta IS NOT NULL AND ultimo_mensaje_at IS NULL;
-- Tambien la que nacio de un retiro: no tiene marca.
DELETE FROM public.conversaciones_meta     WHERE ultimo_mensaje_at IS NULL;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231001100';

NOTIFY pgrst, 'reload schema';

COMMIT;
