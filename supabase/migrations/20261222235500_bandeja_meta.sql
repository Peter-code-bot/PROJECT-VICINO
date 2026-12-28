-- Bandeja de Instagram y Messenger: lo que le escriben a un negocio en su
-- Instagram profesional o en su pagina de Facebook llega a VICINO, y el negocio
-- lo contesta desde ahi. Hermana de 20261217100000_bandeja_whatsapp.sql; no toca
-- nada de WhatsApp.
--
--   1. canales_meta: que cuenta (pagina de Facebook o Instagram profesional) es
--      de que negocio. La conecta un admin.
--   2. conversaciones_meta y mensajes_meta: una conversacion por (canal,
--      persona). El id de la persona solo sirve con esa cuenta (PSID en
--      Messenger, IGSID en Instagram): no es su usuario ni su telefono.
--   3. eventos_webhook_meta: la huella de cada aviso, para no contarlo dos veces.
--   4. RPC ingerir_webhook_meta: el UNICO camino por el que entra un mensaje.
--
-- MODELO DE CONFIANZA: el mismo que WhatsApp. Meta firma cada aviso con
-- HMAC-SHA256 del cuerpo y el App Secret; la firma se comprueba aqui dentro,
-- antes de tocar una fila, asi que la llave anon puede llamar al RPC sin riesgo
-- y Vercel no necesita la service_role. Es la misma app de Meta: si no hay un
-- secreto 'meta_app_secret' en el Vault, vale 'whatsapp_app_secret'.
--
-- LO QUE CONTESTA EL NEGOCIO DESDE SU TELEFONO tambien llega (Meta lo llama
-- "echo") y se guarda como saliente. El eco de lo que se envio desde VICINO se
-- reconoce por su id y, si llega antes de cerrar el envio, por su texto.
--
-- PRIVACIDAD Y RETENCION:
--   - Se guarda el texto, porque la bandeja ES el texto. De un adjunto queda el
--     tipo, nunca su direccion ni el archivo.
--   - El aviso crudo no se guarda: solo su huella y cuantas cosas trajo.
--   - Si la persona borra un mensaje, su texto se borra aqui tambien.
--   - Lo ve solo el negocio dueno de la cuenta (RLS por negocio_id). Un admin ve
--     que cuenta esta conectada a que negocio, NO los mensajes.
--   - Se borra solo: avisos a los 7 dias; mensajes a los 180; conversaciones a
--     los 180 sin actividad y ya sin mensajes; todo, al borrar la cuenta.
--
-- Toda escritura pasa por RPC SECURITY DEFINER con search_path vacio; las tablas
-- solo dan SELECT al cliente, y por RLS.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- La prueba es scripts/sql/arnes-bandeja-meta.

SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. Tablas.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.canales_meta (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  negocio_id      UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  plataforma      TEXT NOT NULL CHECK (plataforma IN ('instagram', 'messenger')),
  -- La cuenta que nombra Meta en cada aviso: el id del Instagram profesional, o
  -- el de la pagina en Messenger.
  cuenta_id       TEXT NOT NULL CHECK (cuenta_id ~ '^[0-9]{5,32}$'),
  -- La pagina por la que se contesta. En Instagram, la que tiene vinculada.
  pagina_id       TEXT NOT NULL CHECK (pagina_id ~ '^[0-9]{5,32}$'),
  nombre_mostrado TEXT CHECK (char_length(nombre_mostrado) <= 100),
  -- 'pausado' = el negocio no puede contestar. Lo que le escriban se sigue
  -- guardando: una pausa no puede costar mensajes.
  estado          TEXT NOT NULL DEFAULT 'activo' CHECK (estado IN ('activo', 'pausado')),
  conectado_por   UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (plataforma, cuenta_id),
  UNIQUE (negocio_id, plataforma),
  -- Para la FK compuesta de las conversaciones: el dueno y la plataforma que
  -- repiten no pueden divergir de su canal ni con un UPDATE a mano.
  UNIQUE (id, negocio_id, plataforma),
  CHECK (plataforma = 'instagram' OR cuenta_id = pagina_id)
);

COMMENT ON TABLE public.canales_meta IS
  'Pagina de Facebook (Messenger) o Instagram profesional conectado a un negocio. Una de cada una por negocio. Sin tokens: viven en el entorno del servidor. Pausado = no contesta; sigue recibiendo.';

CREATE INDEX IF NOT EXISTS canales_meta_conectado_por_idx
  ON public.canales_meta (conectado_por) WHERE conectado_por IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.conversaciones_meta (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  canal_id             UUID NOT NULL,
  -- Repetidos a proposito: la RLS, el indice y la lista no necesitan el join.
  negocio_id           UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  plataforma           TEXT NOT NULL,
  contacto_id          TEXT NOT NULL CHECK (contacto_id ~ '^[0-9]{5,32}$'),
  -- Los avisos no traen el nombre: se le pide a Meta. perfil_consultado_at
  -- recuerda que ya se pidio; si no lo dio, se vuelve a pedir con su siguiente
  -- mensaje.
  nombre_perfil        TEXT CHECK (char_length(nombre_perfil) <= 128),
  usuario_perfil       TEXT CHECK (usuario_perfil ~ '^[A-Za-z0-9._]{1,64}$'),
  perfil_consultado_at TIMESTAMPTZ,
  ultimo_mensaje_texto TEXT CHECK (char_length(ultimo_mensaje_texto) <= 160),
  ultimo_mensaje_at    TIMESTAMPTZ,
  -- Abre la ventana de 24 horas en la que Meta deja contestar.
  ultimo_entrante_at   TIMESTAMPTZ,
  no_leidos            INTEGER NOT NULL DEFAULT 0 CHECK (no_leidos >= 0),
  -- Meta no avisa mensaje por mensaje: dice "entregado (o leido) hasta aqui".
  -- Se guarda porque puede llegar antes que el cierre del envio.
  entregado_hasta      TIMESTAMPTZ,
  leido_hasta          TIMESTAMPTZ,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (canal_id, contacto_id),
  UNIQUE (id, negocio_id),
  FOREIGN KEY (canal_id, negocio_id, plataforma) REFERENCES public.canales_meta (id, negocio_id, plataforma)
    ON DELETE CASCADE ON UPDATE CASCADE
);

COMMENT ON TABLE public.conversaciones_meta IS
  'Una conversacion por (cuenta del negocio, persona que le escribe) en Instagram o Messenger. La escriben solo los RPC. Se purga a los 180 dias sin actividad y sin mensajes (job purgar-conversaciones-meta).';

CREATE INDEX IF NOT EXISTS conversaciones_meta_negocio_reciente_idx
  ON public.conversaciones_meta (negocio_id, ultimo_mensaje_at DESC NULLS LAST);

CREATE TABLE IF NOT EXISTS public.mensajes_meta (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversacion_id UUID NOT NULL,
  negocio_id      UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  direccion       TEXT NOT NULL CHECK (direccion IN ('entrante', 'saliente')),
  -- Id del mensaje en Meta. NULL mientras un envio no se confirma.
  mid             TEXT CHECK (mid ~ '^[!-~]+$' AND char_length(mid) BETWEEN 5 AND 512),
  tipo            TEXT NOT NULL CHECK (tipo IN (
                    'text', 'image', 'audio', 'video', 'file', 'sticker', 'share',
                    'story_mention', 'story_reply', 'template', 'postback',
                    'deleted', 'unsupported', 'unknown')),
  texto           TEXT CHECK (char_length(texto) <= 20000),
  estado          TEXT NOT NULL CHECK (estado IN ('recibido', 'pendiente', 'enviado', 'entregado', 'leido', 'fallido')),
  -- El numero de la ultima edicion aplicada: pueden llegar en desorden.
  ediciones       INTEGER NOT NULL DEFAULT 0,
  error_codigo    INTEGER,
  error_detalle   TEXT CHECK (char_length(error_detalle) <= 500),
  -- Quien lo escribio desde VICINO. NULL = entrante, o contestado desde la app
  -- de Instagram o Facebook.
  enviado_por     UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  marca_tiempo    TIMESTAMPTZ NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Por conversacion y no global: si las dos puntas de una platica estan
  -- conectadas a VICINO, el mismo mensaje existe en las dos bandejas.
  UNIQUE (conversacion_id, mid),
  CHECK ((direccion = 'entrante') = (estado = 'recibido')),
  FOREIGN KEY (conversacion_id, negocio_id) REFERENCES public.conversaciones_meta (id, negocio_id)
    ON DELETE CASCADE ON UPDATE CASCADE
);

COMMENT ON TABLE public.mensajes_meta IS
  'Mensajes de Instagram y Messenger. Entrantes y contestados desde la app: los escribe el webhook. Enviados desde VICINO: preparar_envio_meta (pendiente) y cerrar_envio_meta. Sin adjuntos ni direcciones de adjuntos. Se purga a los 180 dias (job purgar-mensajes-meta).';

CREATE INDEX IF NOT EXISTS mensajes_meta_conversacion_tiempo_idx
  ON public.mensajes_meta (conversacion_id, marca_tiempo DESC);

-- Para la purga por antiguedad.
CREATE INDEX IF NOT EXISTS mensajes_meta_tiempo_idx
  ON public.mensajes_meta (marca_tiempo);

-- Para el ON DELETE de profiles.
CREATE INDEX IF NOT EXISTS mensajes_meta_negocio_idx
  ON public.mensajes_meta (negocio_id);

-- Para el ritmo de preparar_envio_meta, que solo cuenta lo enviado desde VICINO.
CREATE INDEX IF NOT EXISTS mensajes_meta_enviado_por_idx
  ON public.mensajes_meta (enviado_por, created_at DESC) WHERE enviado_por IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.eventos_webhook_meta (
  -- sha256 del cuerpo crudo: Meta reenvia el mismo aviso si no ve un 200.
  huella      TEXT PRIMARY KEY CHECK (huella ~ '^[0-9a-f]{64}$'),
  plataforma  TEXT NOT NULL,
  resultado   JSONB,
  recibido_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.eventos_webhook_meta IS
  'La huella de cada aviso de Instagram o Messenger ya verificado y cuantas cosas trajo, sin su contenido. Para idempotencia y depuracion; ningun rol de cliente lo lee. Se purga a los 7 dias (job purgar-eventos-webhook-meta).';

CREATE INDEX IF NOT EXISTS eventos_webhook_meta_recibido_idx
  ON public.eventos_webhook_meta (recibido_at);

-- ---------------------------------------------------------------------------
-- 2. Privilegios y RLS. Solo SELECT para el cliente, y solo lo propio.
-- ---------------------------------------------------------------------------

ALTER TABLE public.canales_meta         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversaciones_meta  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mensajes_meta        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.eventos_webhook_meta ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.canales_meta         FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.conversaciones_meta  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.mensajes_meta        FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.eventos_webhook_meta FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE public.canales_meta        TO authenticated;
GRANT SELECT ON TABLE public.conversaciones_meta TO authenticated;
-- De los mensajes, todo menos error_detalle: lo que Meta explica de un rechazo es
-- para el equipo. La pantalla dice el motivo a partir de error_codigo.
GRANT SELECT (id, conversacion_id, negocio_id, direccion, mid, tipo, texto, estado, ediciones,
              error_codigo, enviado_por, marca_tiempo, created_at)
  ON TABLE public.mensajes_meta TO authenticated;

DROP POLICY IF EXISTS canales_meta_dueno_o_admin_lee ON public.canales_meta;
CREATE POLICY canales_meta_dueno_o_admin_lee
  ON public.canales_meta
  FOR SELECT
  TO authenticated
  USING (
    negocio_id = (SELECT auth.uid())
    OR public.has_role((SELECT auth.uid()), 'admin'::public.app_role)
  );

-- Conversaciones y mensajes: SOLO el negocio dueno. Ni siquiera el admin.
DROP POLICY IF EXISTS conversaciones_meta_dueno_lee ON public.conversaciones_meta;
CREATE POLICY conversaciones_meta_dueno_lee
  ON public.conversaciones_meta
  FOR SELECT
  TO authenticated
  USING (negocio_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS mensajes_meta_dueno_lee ON public.mensajes_meta;
CREATE POLICY mensajes_meta_dueno_lee
  ON public.mensajes_meta
  FOR SELECT
  TO authenticated
  USING (negocio_id = (SELECT auth.uid()));

-- eventos_webhook_meta: RLS encendida y sin policies = nadie desde el cliente.

-- Realtime: la RLS de arriba decide que cambios ve cada suscriptor.
DO $do$
DECLARE
  v_tabla TEXT;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    FOREACH v_tabla IN ARRAY ARRAY['conversaciones_meta', 'mensajes_meta'] LOOP
      IF NOT EXISTS (
        SELECT 1 FROM pg_publication_tables
         WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = v_tabla
      ) THEN
        EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', v_tabla);
      END IF;
    END LOOP;
  END IF;
END $do$;

-- ---------------------------------------------------------------------------
-- 3. Ayudantes. Ningun rol de cliente los ejecuta: los llaman los RPC de abajo.
-- ---------------------------------------------------------------------------

-- El texto como se guarda y se compara: sin espacios a los lados, con saltos de
-- linea simples. NULL si no queda nada.
CREATE OR REPLACE FUNCTION public.meta_texto(p_texto TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT NULLIF(left(btrim(replace(p_texto, E'\r\n', E'\n'), E' \t\r\n'), 20000), '');
$$;

-- La hora de un evento. Meta la manda en milisegundos y a veces en segundos.
-- Nunca se acepta una del futuro: dejaria abierta la ventana de 24 horas.
CREATE OR REPLACE FUNCTION public.meta_momento(p_marca TEXT)
RETURNS TIMESTAMPTZ
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_marca ~ '^[0-9]{13}$' THEN LEAST(to_timestamp(p_marca::double precision / 1000), now() + interval '5 minutes')
    WHEN p_marca ~ '^[0-9]{10}$' THEN LEAST(to_timestamp(p_marca::double precision), now() + interval '5 minutes')
    ELSE now()
  END;
$$;

-- Meta tiene mas de una docena de tipos de adjunto; aqui se agrupan en los que
-- la bandeja sabe nombrar.
CREATE OR REPLACE FUNCTION public.meta_tipo_de_mensaje(p_msg JSONB)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_msg->>'is_deleted' = 'true' THEN 'deleted'
    WHEN p_msg->>'is_unsupported' = 'true' THEN 'unsupported'
    WHEN jsonb_typeof(p_msg->'reply_to'->'story') = 'object' THEN 'story_reply'
    WHEN jsonb_typeof(p_msg->'attachments'->0) = 'object' THEN
      CASE
        WHEN p_msg->'attachments'->0->'payload'->>'sticker_id' IS NOT NULL THEN 'sticker'
        -- La vista previa de un enlace que va dentro del texto.
        WHEN p_msg->'attachments'->0->>'type' = 'fallback' AND public.meta_texto(p_msg->>'text') IS NOT NULL THEN 'text'
        WHEN p_msg->'attachments'->0->>'type' IN ('image', 'audio', 'video', 'file', 'sticker', 'story_mention', 'template')
          THEN p_msg->'attachments'->0->>'type'
        WHEN p_msg->'attachments'->0->>'type' = 'media' THEN 'file'
        WHEN p_msg->'attachments'->0->>'type' = 'appointment_booking' THEN 'template'
        WHEN p_msg->'attachments'->0->>'type' IN ('share', 'fallback', 'post', 'ig_post', 'reel', 'ig_reel', 'story', 'ig_story')
          THEN 'share'
        ELSE 'unknown'
      END
    WHEN public.meta_texto(p_msg->>'text') IS NOT NULL THEN 'text'
    ELSE 'unknown'
  END;
$$;

-- Deja en la conversacion su ultimo mensaje. Con p_entrante_at, ademas suma uno
-- sin leer, abre la ventana de 24 horas desde esa hora y, si la persona sigue sin
-- nombre, deja que se le vuelva a pedir a Meta.
CREATE OR REPLACE FUNCTION public.meta_refrescar_conversacion(
  p_conversacion_id UUID,
  p_entrante_at     TIMESTAMPTZ DEFAULT NULL
)
RETURNS VOID
LANGUAGE sql
SET search_path = ''
AS $$
  UPDATE public.conversaciones_meta c
     SET ultimo_mensaje_texto = left(coalesce(m.texto, '[' || m.tipo || ']'), 160),
         ultimo_mensaje_at    = m.marca_tiempo,
         ultimo_entrante_at   = GREATEST(c.ultimo_entrante_at, p_entrante_at),
         no_leidos            = c.no_leidos + (p_entrante_at IS NOT NULL)::integer,
         perfil_consultado_at = CASE WHEN p_entrante_at IS NULL OR c.nombre_perfil IS NOT NULL OR c.usuario_perfil IS NOT NULL
                                     THEN c.perfil_consultado_at END,
         updated_at           = now()
    FROM (
      SELECT texto, tipo, marca_tiempo
        FROM public.mensajes_meta
       WHERE conversacion_id = p_conversacion_id
         AND estado NOT IN ('pendiente', 'fallido')
       ORDER BY marca_tiempo DESC, created_at DESC
       LIMIT 1
    ) m
   WHERE c.id = p_conversacion_id;
$$;

-- Lleva a los enviados lo que Meta ya dijo de "entregado hasta" y "leido hasta".
-- Solo avanza: un leido no regresa a entregado.
CREATE OR REPLACE FUNCTION public.meta_aplicar_marcas(p_conversacion_id UUID)
RETURNS VOID
LANGUAGE sql
SET search_path = ''
AS $$
  UPDATE public.mensajes_meta m
     SET estado = CASE WHEN m.marca_tiempo <= c.leido_hasta THEN 'leido' ELSE 'entregado' END
    FROM public.conversaciones_meta c
   WHERE c.id = p_conversacion_id
     AND m.conversacion_id = c.id
     AND ((m.estado IN ('enviado', 'entregado') AND m.marca_tiempo <= c.leido_hasta)
          OR (m.estado = 'enviado' AND m.marca_tiempo <= c.entregado_hasta));
$$;

-- Meta dice que de la cuenta salio el mensaje p_mid. Si es uno que se envio
-- desde VICINO y aun no se cierra, lo cierra; si no, se contesto desde la app y
-- se guarda. FALSE si ya se conocia.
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

-- Un evento de entry[].messaging[]. Devuelve en que cuenta del resumen va.
-- p_entrada es entry[].id: la cuenta a la que Meta le avisa.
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
BEGIN
  IF v_cuenta IS NULL OR v_contacto IS NULL OR v_contacto = v_cuenta OR v_contacto !~ '^[0-9]{5,32}$' THEN
    RETURN 'ignorados';
  END IF;

  -- Sin filtro por estado: una cuenta en pausa sigue recibiendo.
  SELECT id, negocio_id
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
    UPDATE public.mensajes_meta
       SET texto     = public.meta_texto(p_evento->'message_edit'->>'text'),
           ediciones = (p_evento->'message_edit'->>'num_edit')::integer
     WHERE conversacion_id = v_conv_id
       AND mid = p_evento->'message_edit'->>'mid'
       AND tipo <> 'deleted'
       AND ediciones < (p_evento->'message_edit'->>'num_edit')::integer;
    IF NOT FOUND THEN
      RETURN 'ignorados';
    END IF;
    PERFORM public.meta_refrescar_conversacion(v_conv_id);
    RETURN 'editados';
  END IF;

  -- Un boton que toca la persona cuenta como mensaje suyo: abre la ventana.
  IF jsonb_typeof(p_evento->'postback') = 'object' THEN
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

  INSERT INTO public.mensajes_meta (conversacion_id, negocio_id, direccion, mid, tipo, texto, estado, marca_tiempo)
  VALUES (v_conv_id, v_canal.negocio_id, 'entrante', v_mid, v_tipo, v_texto, 'recibido', v_momento)
  ON CONFLICT (conversacion_id, mid) DO NOTHING;
  IF NOT FOUND THEN
    RETURN 'ignorados';
  END IF;

  PERFORM public.meta_refrescar_conversacion(v_conv_id, v_momento);
  RETURN 'nuevos';
END;
$$;

REVOKE ALL ON FUNCTION public.meta_texto(TEXT)                                           FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.meta_momento(TEXT)                                         FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.meta_tipo_de_mensaje(JSONB)                                FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.meta_refrescar_conversacion(UUID, TIMESTAMPTZ)             FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.meta_aplicar_marcas(UUID)                                  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.meta_anotar_saliente(UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ)  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.meta_ingerir_evento(TEXT, TEXT, JSONB)                     FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. El webhook: comprobar la firma de Meta y guardar lo que trae.
--
-- p_firma  : la cabecera X-Hub-Signature-256 tal cual ("sha256=<hex>").
-- p_cuerpo : el cuerpo CRUDO de la peticion, sin reserializar: la firma es de
--            esos bytes exactos.
--
-- Errores:
--   P0401  firma ausente, mal formada o que no coincide  -> la ruta responde 401
--   55000  no hay secreto en el Vault                    -> 503
--   22023  cuerpo demasiado grande                       -> 400
--
-- El tope de 8 segundos vale tambien por la API: PostgREST sube el
-- statement_timeout de la funcion a toda la transaccion (db-hoisted-tx-settings).
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.ingerir_webhook_meta(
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
  v_secreto    TEXT;
  v_firma      TEXT;
  v_esperada   TEXT;
  v_huella     TEXT;
  v_cuerpo     JSONB;
  v_plataforma TEXT;
  v_entry      JSONB;
  v_evento     JSONB;
  v_que        TEXT;
  v_resumen    JSONB := '{"duplicado":false,"nuevos":0,"ecos":0,"estados":0,"editados":0,"eliminados":0,"sin_canal":0,"en_espera":0,"ignorados":0,"fallidos":0}';
BEGIN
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

  -- El mismo tope que la ruta.
  IF octet_length(p_cuerpo) > 3145728 THEN
    RAISE EXCEPTION 'Cuerpo demasiado grande.' USING ERRCODE = '22023';
  END IF;

  SELECT decrypted_secret
    INTO v_secreto
    FROM vault.decrypted_secrets
   WHERE name IN ('meta_app_secret', 'whatsapp_app_secret')
     AND decrypted_secret <> ''
   ORDER BY (name = 'meta_app_secret') DESC, created_at DESC
   LIMIT 1;

  IF v_secreto IS NULL THEN
    RAISE EXCEPTION 'Falta el secreto meta_app_secret (o whatsapp_app_secret) en el Vault.' USING ERRCODE = '55000';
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

  -- jsonb no admite dos cosas que JSON si: U+0000 y medio emoji (un sustituto
  -- suelto, de un texto cortado a la mitad). Si el cast falla, se quitan esos
  -- escapes y se reintenta; \1 devuelve lo que se queda: la barra escapada y el
  -- emoji entero. La firma ya se comprobo. Un cuerpo anidado miles de veces no es un
  -- dato malo sino un limite del servidor (54001).
  BEGIN
    v_cuerpo := p_cuerpo::jsonb;
  EXCEPTION WHEN data_exception OR program_limit_exceeded THEN
    BEGIN
      v_cuerpo := regexp_replace(p_cuerpo,
        '(\\\\|\\u[dD][89abAB][0-9a-fA-F]{2}\\u[dD][c-fC-F][0-9a-fA-F]{2})|\\u[dD][89a-fA-F][0-9a-fA-F]{2}|\\u0000',
        '\1', 'g')::jsonb;
    EXCEPTION WHEN data_exception OR program_limit_exceeded THEN
      -- Es de Meta y repetirlo daria lo mismo: se acepta, y la ruta avisa.
      RETURN v_resumen || jsonb_build_object('fallidos', 1, 'codigo', SQLSTATE);
    END;
  END;

  v_plataforma := CASE v_cuerpo->>'object' WHEN 'page' THEN 'messenger' WHEN 'instagram' THEN 'instagram' END;
  IF v_plataforma IS NULL OR jsonb_typeof(v_cuerpo->'entry') IS DISTINCT FROM 'array' THEN
    RETURN v_resumen || '{"ignorados":1}';
  END IF;

  -- El mismo cuerpo, una sola vez.
  v_huella := encode(sha256(convert_to(p_cuerpo, 'UTF8')), 'hex');
  INSERT INTO public.eventos_webhook_meta (huella, plataforma)
  VALUES (v_huella, v_plataforma)
  ON CONFLICT (huella) DO NOTHING;
  IF NOT FOUND THEN
    RETURN v_resumen || '{"duplicado":true}';
  END IF;

  -- Un solo candado para los avisos y para cerrar envios: el eco de un envio y
  -- su cierre llegan casi a la vez, y juntos dejarian el mensaje dos veces.
  PERFORM pg_advisory_xact_lock(hashtext('meta:webhook'));

  FOR v_entry IN SELECT e FROM jsonb_array_elements(v_cuerpo->'entry') AS t(e) LOOP
    -- standby: la conversacion la lleva otra app conectada a la misma cuenta.
    IF jsonb_typeof(v_entry->'standby') = 'array' THEN
      v_resumen := jsonb_set(v_resumen, '{en_espera}',
        to_jsonb((v_resumen->>'en_espera')::integer + jsonb_array_length(v_entry->'standby')));
    END IF;

    IF jsonb_typeof(v_entry->'messaging') IS DISTINCT FROM 'array' THEN
      v_resumen := jsonb_set(v_resumen, '{ignorados}', to_jsonb((v_resumen->>'ignorados')::integer + 1));
      CONTINUE;
    END IF;

    FOR v_evento IN SELECT m FROM jsonb_array_elements(v_entry->'messaging') AS t(m) LOOP
      -- Un evento con datos que la base no admite no puede tirar el aviso: Meta
      -- lo repetiria igual, y a la hora de fallos da de baja la pagina. Un fallo
      -- de otra clase (la base caida, sin tiempo) si sube, para que reintente.
      BEGIN
        v_que := public.meta_ingerir_evento(v_plataforma, v_entry->>'id', v_evento);
      EXCEPTION WHEN data_exception OR integrity_constraint_violation THEN
        v_que := 'fallidos';
        v_resumen := v_resumen || jsonb_build_object('codigo', SQLSTATE);
      END;
      v_resumen := jsonb_set(v_resumen, ARRAY[v_que], to_jsonb((v_resumen->>v_que)::integer + 1));
    END LOOP;
  END LOOP;

  UPDATE public.eventos_webhook_meta SET resultado = v_resumen WHERE huella = v_huella;
  RETURN v_resumen;
END;
$$;

REVOKE ALL ON FUNCTION public.ingerir_webhook_meta(TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ingerir_webhook_meta(TEXT, TEXT) TO anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. El negocio contesta. Dos pasos, porque entre uno y otro el servidor de Next
--    llama a Meta: preparar deja el mensaje 'pendiente' y cerrar lo marca
--    enviado o fallido. Si el servidor muere en medio, el eco de Meta lo cierra;
--    si tampoco llega, la bandeja lo muestra "sin confirmar" y no se reintenta.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.preparar_envio_meta(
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
  v_texto  TEXT := public.meta_texto(p_texto);
  v_conv   RECORD;
  v_msg_id UUID;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION E'Necesitas iniciar sesi\u00f3n.' USING ERRCODE = '42501';
  END IF;

  -- 55000 y no 42501: la bandeja lee 42501 como falta de sesion.
  IF (SELECT vicino_guard.cuenta_suspendida()) THEN
    RAISE EXCEPTION E'Tu cuenta est\u00e1 suspendida.' USING ERRCODE = '55000';
  END IF;

  SELECT c.id, c.plataforma, c.contacto_id, c.ultimo_entrante_at, k.pagina_id, k.estado AS canal_estado
    INTO v_conv
    FROM public.conversaciones_meta c
    JOIN public.canales_meta k ON k.id = c.canal_id
   WHERE c.id = p_conversacion_id
     AND c.negocio_id = v_uid
   FOR UPDATE OF c;

  IF NOT FOUND THEN
    RAISE EXCEPTION E'No se encontr\u00f3 la conversaci\u00f3n.' USING ERRCODE = 'P0002';
  END IF;

  IF v_texto IS NULL THEN
    RAISE EXCEPTION 'Escribe un mensaje.' USING ERRCODE = '22023';
  END IF;

  -- Los topes son de Meta: Instagram cuenta bytes (una letra con acento ocupa
  -- dos) y Messenger, caracteres.
  IF (v_conv.plataforma = 'instagram' AND octet_length(convert_to(v_texto, 'UTF8')) > 1000)
     OR (v_conv.plataforma = 'messenger' AND char_length(v_texto) > 2000) THEN
    RAISE EXCEPTION E'El mensaje es demasiado largo. Div\u00eddelo en dos.' USING ERRCODE = '22023';
  END IF;

  IF v_conv.canal_estado <> 'activo' THEN
    RAISE EXCEPTION '%', CASE v_conv.plataforma
      WHEN 'instagram' THEN E'Tu Instagram est\u00e1 en pausa. Pide al equipo de VICINO que lo reactive.'
      ELSE E'Tu p\u00e1gina de Facebook est\u00e1 en pausa. Pide al equipo de VICINO que la reactive.' END
      USING ERRCODE = '55000';
  END IF;

  IF v_conv.ultimo_entrante_at IS NULL OR v_conv.ultimo_entrante_at < now() - interval '24 hours' THEN
    RAISE EXCEPTION E'La ventana de 24 horas cerr\u00f3: % solo permite responder dentro de las 24 horas siguientes al \u00faltimo mensaje del cliente. Espera a que te vuelva a escribir.',
      CASE v_conv.plataforma WHEN 'instagram' THEN 'Instagram' ELSE 'Messenger' END
      USING ERRCODE = '55000';
  END IF;

  -- Ritmo por negocio: la llave anon es publica y el RPC se puede llamar sin
  -- pasar por la app. Lo contestado desde Instagram o Facebook no cuenta.
  IF (SELECT count(*) FROM public.mensajes_meta
       WHERE enviado_por = v_uid AND created_at > now() - interval '1 minute') >= 30 THEN
    RAISE EXCEPTION E'Est\u00e1s enviando demasiados mensajes seguidos. Espera un momento.'
      USING ERRCODE = '55000';
  END IF;

  INSERT INTO public.mensajes_meta
    (conversacion_id, negocio_id, direccion, tipo, texto, estado, enviado_por, marca_tiempo)
  VALUES
    (v_conv.id, v_uid, 'saliente', 'text', v_texto, 'pendiente', v_uid, now())
  RETURNING id INTO v_msg_id;

  RETURN jsonb_build_object(
    'mensaje_id',  v_msg_id,
    'plataforma',  v_conv.plataforma,
    'pagina_id',   v_conv.pagina_id,
    'contacto_id', v_conv.contacto_id,
    'texto',       v_texto
  );
END;
$$;

REVOKE ALL ON FUNCTION public.preparar_envio_meta(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.preparar_envio_meta(UUID, TEXT) TO authenticated;

-- Con p_mid, el envio salio y ese es su id en Meta; sin el, fallo. Corrige lo que
-- acaba de pasar, no el historial: nada de hace mas de 15 minutos, que cubre los
-- 10 en los que un aviso encuentra su pendiente (meta_anotar_saliente).
CREATE OR REPLACE FUNCTION public.cerrar_envio_meta(
  p_mensaje_id    UUID,
  p_mid           TEXT DEFAULT NULL,
  p_error_codigo  INTEGER DEFAULT NULL,
  p_error_detalle TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid  UUID := auth.uid();
  v_msg  public.mensajes_meta;
  v_otro public.mensajes_meta;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION E'Necesitas iniciar sesi\u00f3n.' USING ERRCODE = '42501';
  END IF;

  IF p_mid !~ '^[!-~]+$' OR char_length(p_mid) NOT BETWEEN 5 AND 512 THEN
    RAISE EXCEPTION E'Identificador de mensaje inv\u00e1lido.' USING ERRCODE = '22023';
  END IF;

  -- El candado del webhook: el eco de este envio espera a que termine, o ya paso.
  PERFORM pg_advisory_xact_lock(hashtext('meta:webhook'));

  SELECT *
    INTO v_msg
    FROM public.mensajes_meta
   WHERE id = p_mensaje_id
     AND negocio_id = v_uid
     AND enviado_por IS NOT NULL
     AND created_at > now() - interval '15 minutes'
   FOR UPDATE;

  -- No es suyo, es viejo o ya se cerro como fallido: no se dice cual.
  IF NOT FOUND OR v_msg.estado = 'fallido' THEN
    RETURN FALSE;
  END IF;

  IF p_mid IS NULL THEN
    -- Si el eco ya dijo que salio, salio.
    IF v_msg.estado <> 'pendiente' THEN
      RETURN FALSE;
    END IF;
    UPDATE public.mensajes_meta
       SET estado        = 'fallido',
           error_codigo  = p_error_codigo,
           error_detalle = left(NULLIF(btrim(p_error_detalle), ''), 500)
     WHERE id = v_msg.id;
    RETURN TRUE;
  END IF;

  IF v_msg.mid = p_mid THEN
    RETURN TRUE;
  END IF;

  -- El eco llego antes y no encontro este mensaje (Meta cambio el texto, y quedo
  -- como contestado desde la app) o se lo puso a otro con el mismo texto.
  SELECT *
    INTO v_otro
    FROM public.mensajes_meta
   WHERE conversacion_id = v_msg.conversacion_id
     AND mid = p_mid
   FOR UPDATE;

  IF v_otro.direccion = 'entrante' OR v_otro.created_at <= now() - interval '15 minutes' THEN
    RAISE EXCEPTION E'Identificador de mensaje inv\u00e1lido.' USING ERRCODE = '22023';
  ELSIF v_otro.enviado_por IS NOT NULL THEN
    UPDATE public.mensajes_meta SET mid = NULL, estado = 'pendiente' WHERE id = v_otro.id;
  ELSIF v_otro.id IS NOT NULL THEN
    DELETE FROM public.mensajes_meta WHERE id = v_otro.id;
  END IF;

  UPDATE public.mensajes_meta
     SET mid = p_mid, estado = CASE WHEN estado = 'pendiente' THEN 'enviado' ELSE estado END
   WHERE id = v_msg.id;

  -- El id que tenia era de otro mensaje con el mismo texto, que tambien salio.
  IF v_msg.mid IS NOT NULL THEN
    PERFORM public.meta_anotar_saliente(v_msg.conversacion_id, v_msg.mid, v_msg.tipo, v_msg.texto, v_msg.marca_tiempo);
  END IF;

  PERFORM public.meta_aplicar_marcas(v_msg.conversacion_id);
  PERFORM public.meta_refrescar_conversacion(v_msg.conversacion_id);
  RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.cerrar_envio_meta(UUID, TEXT, INTEGER, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cerrar_envio_meta(UUID, TEXT, INTEGER, TEXT) TO authenticated;

-- Pone a cero los sin leer. Si habia alguno, devuelve a quien avisarle en Meta
-- que ya se leyo; si no, NULL.
CREATE OR REPLACE FUNCTION public.marcar_leida_conversacion_meta(p_conversacion_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_res JSONB;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION E'Necesitas iniciar sesi\u00f3n.' USING ERRCODE = '42501';
  END IF;

  UPDATE public.conversaciones_meta c
     SET no_leidos = 0, updated_at = now()
    FROM public.canales_meta k
   WHERE c.id = p_conversacion_id
     AND c.negocio_id = v_uid
     AND c.no_leidos > 0
     AND k.id = c.canal_id
  RETURNING jsonb_build_object('plataforma', c.plataforma, 'pagina_id', k.pagina_id, 'contacto_id', c.contacto_id)
       INTO v_res;

  RETURN v_res;
END;
$$;

REVOKE ALL ON FUNCTION public.marcar_leida_conversacion_meta(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.marcar_leida_conversacion_meta(UUID) TO authenticated;

-- El nombre que dio Meta para la persona. Sin nombre tambien se apunta, para no
-- volver a pedirlo en cada visita; un nombre que ya estaba no se borra.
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

REVOKE ALL ON FUNCTION public.guardar_perfil_conversacion_meta(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.guardar_perfil_conversacion_meta(UUID, TEXT, TEXT) TO authenticated;

-- ---------------------------------------------------------------------------
-- 6. Admin: conectar, pausar y desconectar una cuenta.
--
-- Pasar una cuenta a OTRO negocio no se permite aqui: sus conversaciones
-- cambiarian de dueno en silencio. Se desconecta (borra sus conversaciones) y se
-- vuelve a conectar.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.conectar_canal_meta(
  p_negocio_id      UUID,
  p_plataforma      TEXT,
  p_cuenta_id       TEXT,
  p_pagina_id       TEXT,
  p_nombre_mostrado TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid   UUID := auth.uid();
  v_canal UUID;
BEGIN
  IF v_uid IS NULL OR NOT public.has_role(v_uid, 'admin'::public.app_role) THEN
    RAISE EXCEPTION 'Solo un administrador puede conectar cuentas.' USING ERRCODE = '42501';
  END IF;

  IF p_plataforma IS NULL OR p_plataforma NOT IN ('instagram', 'messenger') THEN
    RAISE EXCEPTION 'La plataforma es instagram o messenger.' USING ERRCODE = '22023';
  END IF;

  IF p_cuenta_id IS NULL OR p_cuenta_id !~ '^[0-9]{5,32}$'
     OR p_pagina_id IS NULL OR p_pagina_id !~ '^[0-9]{5,32}$'
     OR (p_plataforma = 'messenger' AND p_cuenta_id <> p_pagina_id) THEN
    RAISE EXCEPTION E'El identificador de la p\u00e1gina o de la cuenta no es v\u00e1lido.' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_negocio_id AND es_vendedor IS TRUE) THEN
    RAISE EXCEPTION 'Ese perfil no existe o no tiene el modo vendedor activo.' USING ERRCODE = '22023';
  END IF;

  -- De uno en uno: dos admins con la misma pagina a la vez pasarian los dos lo
  -- que sigue.
  PERFORM pg_advisory_xact_lock(hashtext('meta:webhook'));

  -- La pagina tambien cuenta: por ella se contesta, y es de un solo negocio.
  IF EXISTS (
    SELECT 1 FROM public.canales_meta
     WHERE negocio_id <> p_negocio_id
       AND (pagina_id = p_pagina_id OR (plataforma = p_plataforma AND cuenta_id = p_cuenta_id))
  ) THEN
    RAISE EXCEPTION E'Esa cuenta ya est\u00e1 conectada a otro negocio.' USING ERRCODE = '23505';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.canales_meta
     WHERE negocio_id = p_negocio_id AND plataforma = p_plataforma AND cuenta_id <> p_cuenta_id
  ) THEN
    RAISE EXCEPTION 'Ese negocio ya tiene otra cuenta conectada.' USING ERRCODE = '23505';
  END IF;

  INSERT INTO public.canales_meta (negocio_id, plataforma, cuenta_id, pagina_id, nombre_mostrado, conectado_por)
  VALUES (p_negocio_id, p_plataforma, p_cuenta_id, p_pagina_id, left(public.meta_texto(p_nombre_mostrado), 100), v_uid)
  ON CONFLICT (plataforma, cuenta_id) DO UPDATE
     SET pagina_id       = EXCLUDED.pagina_id,
         nombre_mostrado = EXCLUDED.nombre_mostrado,
         conectado_por   = EXCLUDED.conectado_por,
         updated_at      = now()
  RETURNING id INTO v_canal;

  RETURN v_canal;
END;
$$;

REVOKE ALL ON FUNCTION public.conectar_canal_meta(UUID, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.conectar_canal_meta(UUID, TEXT, TEXT, TEXT, TEXT) TO authenticated;

-- En pausa el negocio no puede contestar; lo que le escriban se sigue guardando.
-- Solo el equipo pausa y reactiva: si el negocio pudiera deshacerlo no seria un
-- control.
CREATE OR REPLACE FUNCTION public.cambiar_estado_canal_meta(
  p_canal_id UUID,
  p_activo   BOOLEAN
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
BEGIN
  IF v_uid IS NULL OR NOT public.has_role(v_uid, 'admin'::public.app_role) THEN
    RAISE EXCEPTION 'Solo un administrador puede pausar o reactivar cuentas.' USING ERRCODE = '42501';
  END IF;

  IF p_canal_id IS NULL OR p_activo IS NULL THEN
    RAISE EXCEPTION 'Faltan datos.' USING ERRCODE = '22023';
  END IF;

  UPDATE public.canales_meta
     SET estado = CASE WHEN p_activo THEN 'activo' ELSE 'pausado' END,
         updated_at = now()
   WHERE id = p_canal_id;

  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.cambiar_estado_canal_meta(UUID, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cambiar_estado_canal_meta(UUID, BOOLEAN) TO authenticated;

-- Borra el canal y, en cascada, sus conversaciones y mensajes. Devuelve su
-- pagina y si otro canal la sigue usando: si no, el servidor le dice a Meta que
-- deje de mandar sus avisos. NULL si no existia.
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

REVOKE ALL ON FUNCTION public.eliminar_canal_meta(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.eliminar_canal_meta(UUID) TO authenticated;

-- ---------------------------------------------------------------------------
-- 7. Retencion con pg_cron. Si pg_cron no esta (entorno local), no falla.
-- ---------------------------------------------------------------------------

DO $do$
DECLARE
  v_job RECORD;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    FOR v_job IN
      SELECT * FROM (VALUES
        ('purgar-eventos-webhook-meta', '49 4 * * *',
         $$DELETE FROM public.eventos_webhook_meta WHERE recibido_at < now() - interval '7 days'$$),
        ('purgar-mensajes-meta', '51 4 * * *',
         $$DELETE FROM public.mensajes_meta WHERE marca_tiempo < now() - interval '180 days'$$),
        ('purgar-conversaciones-meta', '57 4 * * *',
         $$DELETE FROM public.conversaciones_meta c WHERE coalesce(c.ultimo_mensaje_at, c.created_at) < now() - interval '180 days' AND NOT EXISTS (SELECT 1 FROM public.mensajes_meta m WHERE m.conversacion_id = c.id)$$)
      ) AS t(nombre, horario, orden)
    LOOP
      IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = v_job.nombre) THEN
        PERFORM cron.unschedule(v_job.nombre);
      END IF;
      PERFORM cron.schedule(v_job.nombre, v_job.horario, v_job.orden);
    END LOOP;
  END IF;
END $do$;

-- ---------------------------------------------------------------------------
-- 8. Lo que tiene que quedar. Si algo no cuadra, no se aplica nada.
-- ---------------------------------------------------------------------------

DO $verify$
BEGIN
  -- PL/pgSQL no lo comprueba al crear la funcion: faltaria al primer envio.
  IF to_regprocedure('vicino_guard.cuenta_suspendida()') IS NULL THEN
    RAISE EXCEPTION 'falta vicino_guard.cuenta_suspendida()';
  END IF;
  IF (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relrowsecurity
         AND c.relname IN ('canales_meta', 'conversaciones_meta', 'mensajes_meta', 'eventos_webhook_meta')) <> 4 THEN
    RAISE EXCEPTION 'alguna tabla quedo sin RLS';
  END IF;
  IF has_table_privilege('anon', 'public.mensajes_meta', 'SELECT')
     OR has_table_privilege('authenticated', 'public.mensajes_meta', 'INSERT, UPDATE, DELETE')
     OR has_table_privilege('authenticated', 'public.eventos_webhook_meta', 'SELECT') THEN
    RAISE EXCEPTION 'el cliente tiene mas permisos de los debidos en las tablas';
  END IF;
  IF has_function_privilege('anon', 'public.preparar_envio_meta(uuid,text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.cerrar_envio_meta(uuid,text,integer,text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.conectar_canal_meta(uuid,text,text,text,text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.meta_ingerir_evento(text,text,jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'una funcion quedo abierta a quien no debe';
  END IF;
END
$verify$;
