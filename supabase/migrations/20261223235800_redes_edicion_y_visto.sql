-- ============================================================================
-- Bandeja de Instagram y Messenger: dos detalles antes de abrirla a negocios
--
-- Va DESPUES de 20261222235500_bandeja_meta.sql. Reemplaza dos de sus funciones
-- con la misma firma y los mismos permisos; no toca tablas ni datos. Repetir la
-- primera regresa las dos: despues hay que volver a correr esta.
--
--   1. meta_ingerir_evento. Si una edicion llegaba antes que su mensaje se
--      perdia, y el original entraba despues con el texto viejo. Ahora entra ella
--      como el mensaje, y el original que llega tarde ya no la pisa.
--   2. marcar_leida_conversacion_meta. Una cuenta suspendida no puede contestar,
--      pero al abrir una conversacion la persona si veia el "visto". Ahora la
--      conversacion queda leida aqui y a la persona no se le avisa.
--
-- Reversion: docs/rollback/20261223235800_redes_edicion_y_visto_rollback.sql
-- ============================================================================

-- Sin la primera, CREATE OR REPLACE las crearia de cero, abiertas a cualquiera.
DO $$
BEGIN
  IF to_regprocedure('public.meta_ingerir_evento(text,text,jsonb)') IS NULL
     OR to_regprocedure('public.marcar_leida_conversacion_meta(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Antes va la migracion 20261222235500_bandeja_meta.';
  END IF;
END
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
  v_edicion  INTEGER := 0;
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

-- Pone a cero los sin leer. Si habia alguno, devuelve a quien avisarle en Meta
-- que ya se leyo; si no, o con la cuenta suspendida, NULL.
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

  IF (SELECT vicino_guard.cuenta_suspendida()) THEN
    RETURN NULL;
  END IF;
  RETURN v_res;
END;
$$;
