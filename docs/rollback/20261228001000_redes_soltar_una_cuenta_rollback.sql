-- Reversion de 20261228001000_redes_soltar_una_cuenta.sql.
--
-- Devuelve meta_ingerir_evento al cuerpo de 20261223235800 y terminar_conexion_de_red al de 20261228000000. La web funciona
-- igual: no hay orden.
--
-- No se pierde nada. La columna conectada_at se queda con sus fechas, que ya solo lee /admin/redes. Si se vuelve a aplicar la
-- migracion siguen valiendo, menos en una cuenta que mientras tanto se haya soltado y vuelto a conectar (se queda la vieja) o
-- conectado por primera vez (se queda vacia): en esas puede entrar lo que Meta repita de antes, hasta que su tienda la suelte
-- y la conecte otra vez.
--
-- Lo que Meta mande de una cuenta desconectada se vuelve a guardar: antes conviene quitarle sus avisos. Quien pidio que se borre
-- lo suyo cuenta con que no: por eso va despues de la de 20261229000300, y con esa migracion puesta se detiene.
--
-- Antes va la de 20261229000400, que cambio las mismas dos. Para quitar tambien 20261228000000, esta va primero.
-- Se corre a mano como postgres, entera. Se puede correr dos veces.

BEGIN;

SET LOCAL lock_timeout = '5s';

-- Sin ellas, CREATE OR REPLACE las crearia de cero, abiertas a cualquiera.
DO $antes$
BEGIN
  IF to_regprocedure('public.meta_ingerir_evento(text,text,jsonb)') IS NULL
     OR to_regprocedure('public.terminar_conexion_de_red(uuid,text,text)') IS NULL THEN
    RAISE EXCEPTION 'No estan las conexiones de las redes: no hay nada que revertir.';
  END IF;
  IF to_regprocedure('public.pedir_borrado_de_meta(text,timestamptz)') IS NOT NULL THEN
    RAISE EXCEPTION 'Antes va la reversion de 20261229000300_avisos_de_meta.sql.';
  END IF;
END
$antes$;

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
             (negocio_id, plataforma, cuenta_id, pagina_id, nombre_mostrado, conectado_por, origen, conexion, conexion_at)
      VALUES (p_negocio_id, v_int.red, p_cuenta_id, v_pagina, left(v_nombre, 100), p_negocio_id, 'vendedor', 'conectando', now())
      ON CONFLICT (plataforma, cuenta_id) DO UPDATE
         SET pagina_id = EXCLUDED.pagina_id,
             nombre_mostrado = coalesce(EXCLUDED.nombre_mostrado, c.nombre_mostrado),
             conectado_por = EXCLUDED.conectado_por, origen = 'vendedor', conexion = 'conectando',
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

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261228001000';

NOTIFY pgrst, 'reload schema';

COMMIT;
