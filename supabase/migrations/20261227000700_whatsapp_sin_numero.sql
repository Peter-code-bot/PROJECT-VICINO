-- Bandeja de WhatsApp: quien escribe con nombre de usuario y sin ensenar su numero.
--
-- WhatsApp dice quien es un cliente con su numero (wa_id), con un identificador
-- propio de cada negocio (bsuid, por ejemplo US.13491208655302741918) o con los dos.
--
--   1. La conversacion guarda los dos, y siempre tiene al menos uno. Tambien el
--      nombre de usuario, si el aviso lo trae.
--   2. Hay una sola conversacion por cliente y numero del negocio. Si el orden de
--      los avisos deja dos, una con el numero y otra con el identificador, se
--      juntan en la del numero en cuanto Meta dice que son la misma persona: los
--      mensajes y lo que falta por leer pasan a ella. La otra fila no se borra: se
--      queda vacia, sin datos del cliente, y unida_a dice cual quedo para quien la
--      tenia abierta. Se va con la limpieza de 180 dias.
--      Dos conversaciones con identificadores distintos no se juntan por el
--      numero, que puede cambiar de dueno: el numero pasa a quien lo usa ahora.
--   3. Cuando alguien cambia de numero o de identificador, su conversacion sigue
--      con los datos nuevos. El aviso queda anotado en ella, sin abrir la ventana
--      de 24 horas ni contar como mensaje sin leer.
--   4. preparar_envio_whatsapp devuelve el numero o, si no lo hay, el
--      identificador.
--
-- Con quien ensena su numero todo sigue igual. Firmas y permisos no cambian.
-- Orden: primero la web que sabe contestar al identificador, despues esto.
-- Regreso: docs/rollback/20261227000700_whatsapp_sin_numero_rollback.sql
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Las pruebas: scripts/test-whatsapp-sin-numero-sql.ts y el arnes de la bandeja
-- (scripts/sql/arnes-bandeja-whatsapp).

SET LOCAL lock_timeout = '5s';

-- Los dos cuerpos que se reemplazan tienen que ser los conocidos, o ya los de aqui.
DO $freno$
DECLARE
  v     RECORD;
  v_md5 TEXT;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('public.ingerir_webhook_whatsapp(text,text)', '35c67599dab147ed6c7577077e4de450', 'bc1e179c64476b92c8bb2de1d20db366'),
      ('public.preparar_envio_whatsapp(uuid,text)',  '09442fab36ea32ac8bbe3f0eab468620', '1e5c5a703720d33fec140df880ec1a44')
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
-- 1. La conversacion: numero, identificador o los dos.
-- ---------------------------------------------------------------------------

ALTER TABLE public.conversaciones_whatsapp
  ALTER COLUMN wa_id DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS bsuid          TEXT CHECK (bsuid ~ '^[A-Z]{2}\.(ENT\.)?[A-Za-z0-9]{1,128}$'),
  ADD COLUMN IF NOT EXISTS usuario_perfil TEXT CHECK (usuario_perfil ~ '^[A-Za-z0-9._]{3,35}$'),
  ADD COLUMN IF NOT EXISTS unida_a        UUID REFERENCES public.conversaciones_whatsapp (id) ON DELETE CASCADE;

DO $identidad$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint
                  WHERE conrelid = 'public.conversaciones_whatsapp'::regclass
                    AND conname = 'conversaciones_whatsapp_identidad_check') THEN
    ALTER TABLE public.conversaciones_whatsapp
      ADD CONSTRAINT conversaciones_whatsapp_identidad_check CHECK (
        CASE WHEN unida_a IS NULL THEN wa_id IS NOT NULL OR bsuid IS NOT NULL
             ELSE unida_a <> id AND wa_id IS NULL AND bsuid IS NULL END);
  END IF;
END
$identidad$;

CREATE UNIQUE INDEX IF NOT EXISTS conversaciones_whatsapp_canal_bsuid_idx
  ON public.conversaciones_whatsapp (canal_id, bsuid);
CREATE INDEX IF NOT EXISTS conversaciones_whatsapp_unida_a_idx
  ON public.conversaciones_whatsapp (unida_a) WHERE unida_a IS NOT NULL;

COMMENT ON TABLE public.conversaciones_whatsapp IS
  'Una conversacion por (numero del negocio, cliente). El cliente es su numero (wa_id), su identificador (bsuid) o los dos. La escribe solo el RPC del webhook y los RPC de envio. Se purga a los 180 dias sin actividad y sin mensajes (job purgar-conversaciones-whatsapp).';
COMMENT ON COLUMN public.conversaciones_whatsapp.bsuid IS
  'Identificador del cliente para este negocio (BSUID de Meta). Dato personal: no se ensena en pantalla ni sale en registros.';
COMMENT ON COLUMN public.conversaciones_whatsapp.usuario_perfil IS
  'Nombre de usuario del cliente en WhatsApp, sin la arroba.';
COMMENT ON COLUMN public.conversaciones_whatsapp.unida_a IS
  'La conversacion de la misma persona en la que siguio esta. La fila queda vacia y no se ensena.';

-- ---------------------------------------------------------------------------
-- 2. Ayudantes del webhook. Solo los llama el, con su candado puesto.
-- ---------------------------------------------------------------------------

-- Meta manda la hora en segundos, como texto. Nunca se acepta una del futuro:
-- dejaria la ventana de 24 horas abierta sin fin.
CREATE OR REPLACE FUNCTION public.whatsapp_momento(p_segundos TEXT)
RETURNS TIMESTAMPTZ
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT CASE WHEN p_segundos ~ '^[0-9]{1,12}$'
              THEN LEAST(to_timestamp(p_segundos::bigint), now() + interval '5 minutes')
              ELSE now() END;
$$;

-- Pasa a p_queda lo que tiene p_sobra: mensajes, sin leer y los nombres que le
-- falten. El numero y el identificador los pone quien llama.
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

-- La conversacion de un cliente, por su numero, su identificador o los dos. La
-- crea si es la primera vez, le anota lo que no se sabia de el y, si tenia dos,
-- las junta. Sin ninguno de los dos no hay conversacion: devuelve NULL.
CREATE OR REPLACE FUNCTION public.whatsapp_conversacion_de(
  p_canal_id   UUID,
  p_negocio_id UUID,
  p_wa_id      TEXT,
  p_bsuid      TEXT,
  p_momento    TIMESTAMPTZ
)
RETURNS UUID
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_num    RECORD;
  v_ide    RECORD;
  v_id     UUID;
  v_al_dia BOOLEAN;
BEGIN
  IF p_wa_id IS NULL AND p_bsuid IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT id, bsuid INTO v_num FROM public.conversaciones_whatsapp WHERE canal_id = p_canal_id AND wa_id = p_wa_id;
  SELECT id, wa_id INTO v_ide FROM public.conversaciones_whatsapp WHERE canal_id = p_canal_id AND bsuid = p_bsuid;
  v_id := coalesce(v_num.id, v_ide.id);

  IF v_id IS NULL THEN
    INSERT INTO public.conversaciones_whatsapp (canal_id, negocio_id, wa_id, bsuid)
    VALUES (p_canal_id, p_negocio_id, p_wa_id, p_bsuid)
    RETURNING id INTO v_id;
    RETURN v_id;
  END IF;

  -- Meta reintenta hasta 7 dias: un aviso atrasado completa lo que falte, pero no
  -- devuelve a nadie a un numero o a un identificador que ya cambio.
  v_al_dia := NOT EXISTS (
    SELECT 1 FROM public.mensajes_whatsapp
     WHERE conversacion_id IN (v_num.id, v_ide.id) AND direccion = 'entrante' AND marca_tiempo > p_momento);

  IF v_num.id <> v_ide.id THEN
    IF NOT v_al_dia AND (v_num.bsuid IS NOT NULL OR v_ide.wa_id IS NOT NULL) THEN
      RETURN v_ide.id;
    ELSIF v_num.bsuid IS NULL THEN
      PERFORM public.whatsapp_unir_conversaciones(v_ide.id, v_num.id);
    ELSE
      -- Ese numero lo tenia otra persona: ahora es de quien escribe.
      UPDATE public.conversaciones_whatsapp SET wa_id = NULL, updated_at = now() WHERE id = v_num.id;
      v_id := v_ide.id;
    END IF;
  END IF;

  UPDATE public.conversaciones_whatsapp c
     SET wa_id      = CASE WHEN v_al_dia THEN coalesce(p_wa_id, c.wa_id) ELSE coalesce(c.wa_id, p_wa_id) END,
         bsuid      = CASE WHEN v_al_dia THEN coalesce(p_bsuid, c.bsuid) ELSE coalesce(c.bsuid, p_bsuid) END,
         updated_at = now()
   WHERE c.id = v_id;
  RETURN v_id;
END;
$$;

-- Aviso de que un cliente cambio de numero (user_changed_number) o de
-- identificador (user_changed_user_id). Devuelve su conversacion, ya con los datos
-- nuevos, o NULL si nunca habia escrito o el aviso no dice cuales son.
CREATE OR REPLACE FUNCTION public.whatsapp_cambiar_identidad(
  p_canal_id   UUID,
  p_negocio_id UUID,
  p_msg        JSONB,
  p_momento    TIMESTAMPTZ
)
RETURNS UUID
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  c_numero      CONSTANT TEXT := '^[1-9][0-9]{6,15}$';
  c_bsuid       CONSTANT TEXT := '^[A-Z]{2}\.(?:ENT\.)?[A-Za-z0-9]{1,128}$';
  v_wa_id       TEXT := substring(p_msg->'system'->>'wa_id' FROM c_numero);
  v_bsuid       TEXT := substring(p_msg->'system'->>'user_id' FROM c_bsuid);
  v_wa_id_antes TEXT := NULLIF(substring(p_msg->>'from' FROM c_numero), v_wa_id);
  v_bsuid_antes TEXT := coalesce(substring(p_msg->'system'->>'previous_user_id' FROM c_bsuid),
                                 NULLIF(substring(p_msg->>'from_user_id' FROM c_bsuid), v_bsuid));
  v_id          UUID;
  v_otra        RECORD;
BEGIN
  IF (v_wa_id IS NULL AND v_bsuid IS NULL)
     OR NOT EXISTS (SELECT 1 FROM public.conversaciones_whatsapp
                     WHERE canal_id = p_canal_id AND (wa_id = v_wa_id_antes OR bsuid = v_bsuid_antes)) THEN
    RETURN NULL;
  END IF;

  v_id := public.whatsapp_conversacion_de(p_canal_id, p_negocio_id, v_wa_id_antes, v_bsuid_antes, p_momento);

  -- Un aviso atrasado: despues ya escribio con los datos que tiene ahora.
  IF EXISTS (SELECT 1 FROM public.mensajes_whatsapp
              WHERE conversacion_id = v_id AND direccion = 'entrante' AND marca_tiempo > p_momento) THEN
    RETURN v_id;
  END IF;

  -- Si el aviso no dice el identificador nuevo, vale el que ya se sabia.
  v_bsuid := coalesce(v_bsuid, (SELECT bsuid FROM public.conversaciones_whatsapp WHERE id = v_id));

  FOR v_otra IN
    SELECT id, wa_id, bsuid FROM public.conversaciones_whatsapp
     WHERE canal_id = p_canal_id AND id <> v_id AND (wa_id = v_wa_id OR bsuid = v_bsuid)
  LOOP
    IF v_otra.bsuid <> v_bsuid THEN
      -- El numero nuevo lo tenia otra persona.
      UPDATE public.conversaciones_whatsapp SET wa_id = NULL, updated_at = now() WHERE id = v_otra.id;
    ELSE
      -- Ya habia escrito con los datos nuevos, antes de que llegara este aviso.
      PERFORM public.whatsapp_unir_conversaciones(v_otra.id, v_id);
      v_wa_id := coalesce(v_wa_id, v_otra.wa_id);
      v_bsuid := coalesce(v_bsuid, v_otra.bsuid);
    END IF;
  END LOOP;

  -- Si cambio de numero y no se dice cual es el nuevo, el de antes ya no es suyo.
  UPDATE public.conversaciones_whatsapp c
     SET wa_id      = CASE WHEN p_msg->'system'->>'type' = 'user_changed_number' THEN v_wa_id ELSE coalesce(v_wa_id, c.wa_id) END,
         bsuid      = v_bsuid,
         updated_at = now()
   WHERE c.id = v_id;
  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.whatsapp_momento(TEXT)                                         FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.whatsapp_unir_conversaciones(UUID, UUID)                       FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.whatsapp_conversacion_de(UUID, UUID, TEXT, TEXT, TIMESTAMPTZ)  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.whatsapp_cambiar_identidad(UUID, UUID, JSONB, TIMESTAMPTZ)     FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. El webhook. Lo demas del cuerpo es igual a 20261223235500.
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
  c_numero       CONSTANT TEXT := '^[1-9][0-9]{6,15}$';
  c_bsuid        CONSTANT TEXT := '^[A-Z]{2}\.(?:ENT\.)?[A-Za-z0-9]{1,128}$';
  v_secreto      TEXT;
  v_firma        TEXT;
  v_esperada     TEXT;
  v_huella       TEXT;
  v_cuerpo       JSONB;
  v_evento_id    UUID;
  v_entry        JSONB;
  v_change       JSONB;
  v_value        JSONB;
  v_msg          JSONB;
  v_st           JSONB;
  v_canal        RECORD;
  v_conv_id      UUID;
  v_phone        TEXT;
  v_phones       TEXT[] := '{}';
  v_wamid        TEXT;
  v_de           TEXT;
  v_bsuid        TEXT;
  v_contacto     RECORD;
  v_cambio       TEXT;
  v_tipo         TEXT;
  v_texto        TEXT;
  v_momento      TIMESTAMPTZ;
  v_estado       TEXT;
  v_codigo_txt   TEXT;
  v_codigo       INTEGER;
  v_detalle      TEXT;
  v_nuevos       INTEGER := 0;
  v_estados      INTEGER := 0;
  v_huerfanos    INTEGER := 0;
  v_propio       TEXT;
  v_envio        RECORD;
  v_sin_canal    INTEGER := 0;
  v_ignorados    INTEGER := 0;
  v_resultado    JSONB;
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
    RETURN jsonb_build_object('duplicado', false, 'nuevos', 0, 'estados', 0,
                              'estados_sin_mensaje', 0, 'sin_canal', 0, 'ignorados', 1);
  END IF;

  -- 4.3 Idempotencia: el mismo cuerpo, una sola vez.
  v_huella := encode(sha256(convert_to(p_cuerpo, 'UTF8')), 'hex');

  INSERT INTO public.eventos_webhook_whatsapp (huella, cuerpo)
  VALUES (v_huella, v_cuerpo)
  ON CONFLICT (huella) DO NOTHING
  RETURNING id INTO v_evento_id;

  IF v_evento_id IS NULL THEN
    RETURN jsonb_build_object('duplicado', true, 'nuevos', 0, 'estados', 0,
                              'estados_sin_mensaje', 0, 'sin_canal', 0, 'ignorados', 0);
  END IF;

  -- Un solo cerrojo para todos los avisos. Uno por numero permitiria que dos
  -- avisos con varios numeros en distinto orden se bloquearan entre si
  -- (40P01); con el volumen de un webhook (segundos entre avisos) este
  -- cerrojo unico no cuesta nada y no puede abrazarse.
  PERFORM pg_advisory_xact_lock(hashtext('whatsapp:webhook'));

  -- 4.4 Recorrer entry[].changes[].value.
  IF jsonb_typeof(v_cuerpo->'entry') <> 'array' THEN
    v_ignorados := v_ignorados + 1;
  ELSE
  FOR v_entry IN SELECT e FROM jsonb_array_elements(v_cuerpo->'entry') AS t(e) LOOP
    IF jsonb_typeof(v_entry->'changes') <> 'array' THEN
      v_ignorados := v_ignorados + 1;
      CONTINUE;
    END IF;

    FOR v_change IN SELECT c FROM jsonb_array_elements(v_entry->'changes') AS t(c) LOOP
      IF v_change->>'field' IS DISTINCT FROM 'messages' OR jsonb_typeof(v_change->'value') <> 'object' THEN
        v_ignorados := v_ignorados + 1;
        CONTINUE;
      END IF;

      v_value := v_change->'value';
      v_phone := v_value->'metadata'->>'phone_number_id';

      IF v_phone IS NULL OR v_phone !~ '^[0-9]{5,32}$' THEN
        v_ignorados := v_ignorados + 1;
        CONTINUE;
      END IF;

      IF NOT (v_phone = ANY (v_phones)) THEN
        v_phones := array_append(v_phones, v_phone);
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
        v_sin_canal := v_sin_canal + 1;
        CONTINUE;
      END IF;

      -- Mensajes entrantes.
      IF jsonb_typeof(v_value->'messages') = 'array' THEN
        FOR v_msg IN SELECT m FROM jsonb_array_elements(v_value->'messages') AS t(m) LOOP
          v_wamid := v_msg->>'id';

          IF v_wamid IS NULL OR v_wamid !~ '^[A-Za-z0-9._+/=-]{10,200}$' THEN
            v_ignorados := v_ignorados + 1;
            CONTINUE;
          END IF;

          v_tipo := coalesce(v_msg->>'type', 'unknown');

          -- Una edicion o un borrado de un mensaje anterior no es un mensaje
          -- nuevo: en el piloto se ignoran (el texto original se queda).
          IF v_tipo IN ('edit', 'revoke') THEN
            v_ignorados := v_ignorados + 1;
            CONTINUE;
          END IF;

          IF v_tipo NOT IN ('text', 'image', 'audio', 'video', 'document', 'sticker', 'location',
                            'contacts', 'interactive', 'button', 'reaction', 'order', 'system',
                            'unsupported') THEN
            v_tipo := 'unknown';
          END IF;

          -- El mismo mensaje en otro aviso: ya esta en la bandeja.
          CONTINUE WHEN EXISTS (SELECT 1 FROM public.mensajes_whatsapp WHERE wamid = v_wamid);

          v_momento := public.whatsapp_momento(v_msg->>'timestamp');
          v_texto   := public.whatsapp_texto_de_mensaje(v_msg);
          v_cambio  := CASE WHEN v_tipo = 'system' THEN v_msg->'system'->>'type' END;

          IF v_cambio IN ('user_changed_number', 'user_changed_user_id') THEN
            v_conv_id := public.whatsapp_cambiar_identidad(v_canal.id, v_canal.negocio_id, v_msg, v_momento);
            v_texto   := CASE v_cambio WHEN 'user_changed_number' THEN E'Cambi\u00f3 de n\u00famero.'
                                       ELSE E'Actualiz\u00f3 su cuenta de WhatsApp.' END;
          ELSE
            -- Quien escribe llega con su numero, con su identificador o con los
            -- dos. Lo que falte en el mensaje puede venir en su contacto.
            v_de    := substring(v_msg->>'from' FROM c_numero);
            v_bsuid := substring(v_msg->>'from_user_id' FROM c_bsuid);
            SELECT substring(c->>'wa_id' FROM c_numero)                             AS numero,
                   substring(c->>'user_id' FROM c_bsuid)                            AS bsuid,
                   NULLIF(btrim(left(c->'profile'->>'name', 128)), '')              AS nombre,
                   substring(c->'profile'->>'username' FROM '^[A-Za-z0-9._]{3,35}$') AS usuario
              INTO v_contacto
              FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_value->'contacts') = 'array'
                                             THEN v_value->'contacts' ELSE '[]' END) AS t(c)
             WHERE c->>'wa_id' = v_de OR c->>'user_id' = v_bsuid
             LIMIT 1;
            v_conv_id := public.whatsapp_conversacion_de(v_canal.id, v_canal.negocio_id,
              coalesce(v_de, v_contacto.numero), coalesce(v_bsuid, v_contacto.bsuid), v_momento);
          END IF;

          -- No se sabe de quien es, o cambio de datos alguien que nunca escribio.
          IF v_conv_id IS NULL THEN
            v_ignorados := v_ignorados + 1;
            CONTINUE;
          END IF;

          INSERT INTO public.mensajes_whatsapp
            (conversacion_id, negocio_id, direccion, wamid, tipo, texto, estado, contexto_wamid, marca_tiempo)
          VALUES
            (v_conv_id, v_canal.negocio_id, 'entrante', v_wamid, v_tipo, v_texto, 'recibido',
             left(v_msg->'context'->>'id', 200), v_momento);
          v_nuevos := v_nuevos + 1;

          -- Un cambio de numero o de identificador se anota en la conversacion,
          -- pero no lo escribio el cliente: no abre la ventana de 24 horas ni
          -- queda sin leer.
          CONTINUE WHEN v_cambio IN ('user_changed_number', 'user_changed_user_id');

          -- El nombre y el nombre de usuario son los que el cliente tiene puestos
          -- en WhatsApp: se toman los mas recientes que lleguen (puede
          -- cambiarlos), y si un aviso no los trae se conservan los anteriores.
          -- Un aviso puede llegar fuera de orden (Meta reintenta hasta 7 dias):
          -- el texto del ultimo mensaje solo cambia si este es, de verdad, el
          -- mas reciente.
          UPDATE public.conversaciones_whatsapp
             SET nombre_perfil        = coalesce(v_contacto.nombre, nombre_perfil),
                 usuario_perfil       = coalesce(v_contacto.usuario, usuario_perfil),
                 ultimo_mensaje_texto = CASE WHEN ultimo_mensaje_at IS NULL OR v_momento >= ultimo_mensaje_at
                                             THEN left(coalesce(v_texto, '[' || v_tipo || ']'), 160)
                                             ELSE ultimo_mensaje_texto END,
                 ultimo_mensaje_at    = GREATEST(ultimo_mensaje_at, v_momento),
                 ultimo_entrante_at   = GREATEST(ultimo_entrante_at, v_momento),
                 no_leidos            = no_leidos + 1,
                 updated_at           = now()
           WHERE id = v_conv_id;
        END LOOP;
      END IF;

      -- Estados de mensajes que enviamos nosotros (sent/delivered/read/failed).
      IF jsonb_typeof(v_value->'statuses') = 'array' THEN
        FOR v_st IN SELECT s FROM jsonb_array_elements(v_value->'statuses') AS t(s) LOOP
          v_estado := CASE v_st->>'status'
                        WHEN 'sent'      THEN 'enviado'
                        WHEN 'delivered' THEN 'entregado'
                        WHEN 'read'      THEN 'leido'
                        WHEN 'failed'    THEN 'fallido'
                        ELSE NULL
                      END;
          v_wamid := v_st->>'id';

          IF v_estado IS NULL OR v_wamid IS NULL OR v_wamid !~ '^[A-Za-z0-9._+/=-]{10,200}$' THEN
            v_ignorados := v_ignorados + 1;
            CONTINUE;
          END IF;

          -- El estado de un envio a un numero dice tambien el identificador de esa
          -- persona: si su conversacion aun no lo tiene, se le anota.
          v_de    := substring(v_st->>'recipient_id' FROM c_numero);
          v_bsuid := substring(v_st->>'recipient_user_id' FROM c_bsuid);
          IF v_bsuid IS NOT NULL AND EXISTS (SELECT 1 FROM public.conversaciones_whatsapp
                                              WHERE canal_id = v_canal.id AND wa_id = v_de AND bsuid IS NULL) THEN
            PERFORM public.whatsapp_conversacion_de(v_canal.id, v_canal.negocio_id, v_de, v_bsuid,
              public.whatsapp_momento(v_st->>'timestamp'));
          END IF;

          v_codigo_txt := v_st->'errors'->0->>'code';
          v_codigo := CASE WHEN v_estado = 'fallido' AND v_codigo_txt ~ '^[0-9]{1,9}$'
                           THEN v_codigo_txt::integer ELSE NULL END;
          v_detalle := CASE WHEN v_estado = 'fallido'
                            THEN left(btrim(coalesce(v_st->'errors'->0->>'title', '') || ' ' ||
                                            coalesce(v_st->'errors'->0->'error_data'->>'details', '')), 500)
                            ELSE NULL END;

          UPDATE public.mensajes_whatsapp m
             SET estado        = v_estado,
                 error_codigo  = CASE WHEN v_estado = 'fallido' THEN v_codigo ELSE m.error_codigo END,
                 error_detalle = CASE WHEN v_estado = 'fallido' THEN v_detalle ELSE m.error_detalle END
           WHERE m.wamid = v_wamid
             AND m.direccion = 'saliente'
             AND m.negocio_id = v_canal.negocio_id
             AND public.whatsapp_rango_estado(v_estado) > public.whatsapp_rango_estado(m.estado);

          IF FOUND THEN
            v_estados := v_estados + 1;
          ELSIF NOT EXISTS (SELECT 1 FROM public.mensajes_whatsapp WHERE wamid = v_wamid) THEN
            -- Todavia no hay fila con ese wamid: Meta no nos lo dio a tiempo, o este
            -- estado le gano a cerrar_envio_whatsapp. Con el envio mandamos el id del
            -- mensaje y Meta lo repite aqui: si sigue pendiente, se cierra con el.
            v_propio := v_st->>'biz_opaque_callback_data';
            UPDATE public.mensajes_whatsapp m
               SET wamid = v_wamid, estado = v_estado, error_codigo = v_codigo, error_detalle = v_detalle
             WHERE m.id = CASE WHEN v_propio ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN v_propio::uuid END
               AND m.direccion = 'saliente'
               AND m.estado = 'pendiente'
               AND m.negocio_id = v_canal.negocio_id
            RETURNING m.conversacion_id, m.texto, m.marca_tiempo INTO v_envio;

            IF FOUND THEN
              v_estados := v_estados + 1;
              -- Con la hora en que se mando, no la de ahora: Meta puede tardar en
              -- avisar y el cliente pudo escribir despues.
              IF v_estado <> 'fallido' THEN
                UPDATE public.conversaciones_whatsapp
                   SET ultimo_mensaje_texto = CASE WHEN ultimo_mensaje_at IS NULL OR v_envio.marca_tiempo >= ultimo_mensaje_at
                                                   THEN left(v_envio.texto, 160) ELSE ultimo_mensaje_texto END,
                       ultimo_mensaje_at    = GREATEST(ultimo_mensaje_at, v_envio.marca_tiempo),
                       updated_at           = now()
                 WHERE id = v_envio.conversacion_id;
              END IF;
            ELSE
              -- Sin nuestro identificador: se guarda el de mayor rango para que
              -- cerrar_envio_whatsapp lo aplique.
              INSERT INTO public.estados_huerfanos_whatsapp (wamid, negocio_id, estado, error_codigo, error_detalle)
              VALUES (v_wamid, v_canal.negocio_id, v_estado, v_codigo, v_detalle)
              ON CONFLICT (wamid) DO UPDATE
                 SET estado        = EXCLUDED.estado,
                     error_codigo  = EXCLUDED.error_codigo,
                     error_detalle = EXCLUDED.error_detalle,
                     recibido_at   = now()
               WHERE public.whatsapp_rango_estado(EXCLUDED.estado) > public.whatsapp_rango_estado(public.estados_huerfanos_whatsapp.estado);
              v_huerfanos := v_huerfanos + 1;
            END IF;
          END IF;
        END LOOP;
      END IF;
    END LOOP;
  END LOOP;
  END IF;

  v_resultado := jsonb_build_object(
    'duplicado',           false,
    'nuevos',              v_nuevos,
    'estados',             v_estados,
    'estados_sin_mensaje', v_huerfanos,
    'sin_canal',           v_sin_canal,
    'ignorados',           v_ignorados
  );

  -- Minimizacion: un aviso que no dejo nada en la bandeja (numero sin
  -- conectar, solo ruido) no conserva su contenido ni 7 dias; quedan la
  -- huella (idempotencia), el resumen y los numeros que traia, que es lo que
  -- hace falta para depurar "no me llegan mensajes".
  IF v_nuevos = 0 AND v_estados = 0 AND v_huerfanos = 0 THEN
    UPDATE public.eventos_webhook_whatsapp
       SET cuerpo    = jsonb_build_object('object', v_cuerpo->>'object', 'redactado', true,
                                          'phone_number_ids', to_jsonb(v_phones)),
           resultado = v_resultado
     WHERE id = v_evento_id;
  ELSE
    UPDATE public.eventos_webhook_whatsapp SET resultado = v_resultado WHERE id = v_evento_id;
  END IF;

  RETURN v_resultado;
END;
$$;

-- ---------------------------------------------------------------------------
-- 4. Contestar. Lo demas del cuerpo es igual a 20261222003000.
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
  -- llave anon es publica y el RPC se puede llamar sin pasar por la app.
  SELECT count(*)
    INTO v_ritmo
    FROM public.mensajes_whatsapp
   WHERE negocio_id = v_uid
     AND direccion = 'saliente'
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

DO $verify$
DECLARE
  v_funcion REGPROCEDURE;
  v_rol     TEXT;
BEGIN
  FOR v_funcion IN SELECT p.oid::regprocedure FROM pg_catalog.pg_proc p
                    WHERE p.pronamespace = 'public'::regnamespace
                      AND p.proname IN ('whatsapp_momento', 'whatsapp_unir_conversaciones',
                                        'whatsapp_conversacion_de', 'whatsapp_cambiar_identidad') LOOP
    FOREACH v_rol IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF has_function_privilege(v_rol, v_funcion, 'EXECUTE') THEN
        RAISE EXCEPTION '% puede llamar a %', v_rol, v_funcion;
      END IF;
    END LOOP;
  END LOOP;
  IF has_function_privilege('anon', 'public.preparar_envio_whatsapp(uuid,text)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.preparar_envio_whatsapp(uuid,text)', 'EXECUTE')
     OR NOT has_function_privilege('anon', 'public.ingerir_webhook_whatsapp(text,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'cambiaron los permisos del webhook o del envio';
  END IF;
END
$verify$;
