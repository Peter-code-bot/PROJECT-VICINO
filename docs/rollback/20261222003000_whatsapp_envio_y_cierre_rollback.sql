-- Reversion de 20261222003000_whatsapp_envio_y_cierre.sql
--
-- Devuelve los dos RPC a como los dejo 20261217100000 y quita la version del
-- ledger para poder aplicarla de nuevo. La web funciona con las dos versiones.
--
-- Se corre a mano como postgres, entera. Se puede correr dos veces.

BEGIN;

SET LOCAL lock_timeout = '5s';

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

  IF p_conversacion_id IS NULL THEN
    RAISE EXCEPTION E'Falta la conversaci\u00f3n.' USING ERRCODE = '22023';
  END IF;

  IF v_texto IS NULL OR char_length(v_texto) < 1 OR char_length(v_texto) > 4096 THEN
    RAISE EXCEPTION 'El mensaje debe tener entre 1 y 4096 caracteres.' USING ERRCODE = '22023';
  END IF;

  SELECT c.id, c.wa_id, c.ultimo_entrante_at, k.phone_number_id, k.estado AS canal_estado
    INTO v_conv
    FROM public.conversaciones_whatsapp c
    JOIN public.canales_whatsapp k ON k.id = c.canal_id
   WHERE c.id = p_conversacion_id
     AND c.negocio_id = v_uid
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

  RETURN jsonb_build_object(
    'mensaje_id',      v_msg_id,
    'phone_number_id', v_conv.phone_number_id,
    'wa_id',           v_conv.wa_id,
    'texto',           v_texto
  );
END;
$$;

REVOKE ALL ON FUNCTION public.preparar_envio_whatsapp(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.preparar_envio_whatsapp(UUID, TEXT) TO authenticated;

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

REVOKE ALL ON FUNCTION public.cerrar_envio_whatsapp(UUID, TEXT, INTEGER, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cerrar_envio_whatsapp(UUID, TEXT, INTEGER, TEXT) TO authenticated;

DO $ledger$
BEGIN
  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    EXECUTE $q$DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261222003000'$q$;
  END IF;
END
$ledger$;

COMMIT;
