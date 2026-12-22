-- Pago al recibir: los avisos del chat y el filtro del codigo.
--
--   pagos_aviso_chat          no escribe entre dos personas bloqueadas, no intenta un aviso que ya existe (sumaba
--                             un no leido sin mensaje) y, si el aviso falla, el pago sigue y queda un WARNING y
--                             una alerta aviso_fallido en /admin/pagos: nadie lo vuelve a intentar.
--   pagos_alertas             acepta ese tipo. Con inconsistencia taparia una de dinero de la misma orden, porque
--                             solo cabe una abierta por tipo.
--   pagos_filtro_codigo_chat  tapa el texto antes de congelar el codigo y de anotarlo: si eso falla, el mensaje
--                             sale tapado igual. Si no puede comprobar el codigo, el mensaje pasa, como antes.
--
-- FRENO. Parte de los cuerpos de 20261217090100 y 20261217090500 y de los tipos de alerta de 20261217090000. Si los
-- vivos son otros, se detiene sin aplicar nada: hay que rehacer el cambio sobre la definicion viva.
--
-- Sin BEGIN/COMMIT: scripts/apply-migration.mjs envuelve el archivo.
-- Reversion: docs/rollback/20261222140000_pagos_avisos_del_chat_rollback.sql

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v     record;
  v_md5 text;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('public.pagos_aviso_chat(uuid, text)', '9c48320a9ab591f99ecb73dc2b6c744b'),
      ('public.pagos_filtro_codigo_chat()',   '03abaec969e2f11e9547e0d5eea1d010')
    ) t(funcion, esperado)
  LOOP
    v_md5 := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
               WHERE p.oid = to_regprocedure(v.funcion));
    IF v_md5 IS DISTINCT FROM v.esperado THEN
      RAISE EXCEPTION 'pagos: el cuerpo vivo de % no es el revisado (md5 %). No se aplica nada.', v.funcion, v_md5;
    END IF;
  END LOOP;
  v_md5 := (SELECT md5(string_agg(m[1], ',' ORDER BY m[1] COLLATE "C"))
              FROM pg_catalog.pg_constraint c
             CROSS JOIN LATERAL regexp_matches(pg_catalog.pg_get_constraintdef(c.oid), '''(\w+)''', 'g') m
             WHERE c.conrelid = 'public.pagos_alertas'::regclass AND c.conname = 'pagos_alertas_tipo_check');
  IF v_md5 IS DISTINCT FROM 'f015b9631e71597c0a951231de7ee2c8' THEN
    RAISE EXCEPTION 'pagos: los tipos de alerta vivos no son los revisados (md5 %). No se aplica nada.', v_md5;
  END IF;
END
$freno$;

ALTER TABLE public.pagos_alertas
  DROP CONSTRAINT pagos_alertas_tipo_check,
  ADD CONSTRAINT pagos_alertas_tipo_check CHECK (tipo IN (
    'fuera_de_banda', 'captura_fallida', 'captura_atascada', 'operacion_atascada',
    'anulacion_fallida', 'reembolso_fallido', 'autorizacion_vencida',
    'autorizacion_por_vencer', 'vendedor_suspendido', 'contracargo', 'reclamo_abierto',
    'evento_atascado', 'trabajador_sin_latido', 'inconsistencia', 'aviso_fallido'));

-- Aviso centrado en el chat de la venta (B6): pago_apartado con autor el comprador, pago_cobrado con autor el
-- vendedor; uno por venta y tipo. Sin chat, sin venta, con el chat borrado o con un bloqueo entre las partes no
-- hace nada. Lo llama pagos_cambiar_estado dentro de la transaccion del pago: por eso su fallo no sale de aqui.
CREATE OR REPLACE FUNCTION public.pagos_aviso_chat(p_orden_id uuid, p_tipo text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_orden public.ordenes_pago%ROWTYPE;
  v_autor uuid;
  v_texto text;
BEGIN
  IF p_tipo = 'pago_apartado' THEN
    v_texto := 'Pago al recibir: el banco apart' || chr(243) || ' el monto. Se cobra cuando el comprador da su c'
      || chr(243) || 'digo.';
  ELSIF p_tipo = 'pago_cobrado' THEN
    v_texto := 'Pago al recibir: cobrado.';
  ELSE
    RAISE EXCEPTION 'pagos: aviso desconocido' USING ERRCODE = 'PT422', HINT = 'evento_invalido';
  END IF;

  SELECT * INTO v_orden FROM public.ordenes_pago WHERE id = p_orden_id;
  IF NOT FOUND OR v_orden.chat_id IS NULL OR v_orden.sale_confirmation_id IS NULL THEN
    RETURN;
  END IF;
  v_autor := CASE p_tipo WHEN 'pago_apartado' THEN v_orden.buyer_id ELSE v_orden.seller_id END;
  IF v_autor IS NULL OR NOT EXISTS (
       SELECT 1 FROM public.chats c
        WHERE c.id = v_orden.chat_id AND v_autor IN (c.comprador_id, c.vendedor_id)) THEN
    RETURN;
  END IF;

  BEGIN
    -- El guardia de bloqueo de messages no mira a esta funcion (corre como su dueno): aqui va la misma regla.
    IF EXISTS (SELECT 1 FROM public.user_blocks b
                WHERE (b.blocker_id = v_orden.buyer_id AND b.blocked_id = v_orden.seller_id)
                   OR (b.blocker_id = v_orden.seller_id AND b.blocked_id = v_orden.buyer_id)) THEN
      RETURN;
    END IF;
    -- Ya avisado: ni se intenta. Los BEFORE INSERT de messages suman el no leido antes de que ON CONFLICT
    -- descarte el mensaje.
    IF EXISTS (SELECT 1 FROM public.messages m
                WHERE m.sale_confirmation_id = v_orden.sale_confirmation_id AND m.message_type = p_tipo
                  AND m.message_type IN ('pago_apartado', 'pago_cobrado')) THEN
      RETURN;
    END IF;
    INSERT INTO public.messages (chat_id, autor_id, texto, sale_confirmation_id, message_type)
    VALUES (v_orden.chat_id, v_autor, v_texto, v_orden.sale_confirmation_id, p_tipo)
    ON CONFLICT (sale_confirmation_id, message_type)
      WHERE message_type IN ('pago_apartado', 'pago_cobrado') AND sale_confirmation_id IS NOT NULL
    DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'pagos_aviso_chat: la orden % se quedo sin el aviso % (%)', p_orden_id, p_tipo, SQLSTATE;
    BEGIN
      PERFORM public.pagos_alertar('aviso_fallido', p_orden_id, NULL,
        jsonb_build_object('aviso', p_tipo, 'sqlstate', SQLSTATE));
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'pagos_aviso_chat: la orden % tampoco tiene su alerta (%)', p_orden_id, SQLSTATE;
    END;
  END;
END
$$;

-- Toma los digitos del texto (los de ancho completo pasan a ASCII), los primeros 200, y compara cada ventana de 6
-- con el HMAC del codigo vigente de cada orden autorizada entre las dos personas del chat. Si coincide, reemplaza
-- el texto (no rechaza: con RAISE la anotacion se perderia), congela el codigo y anota codigo_en_chat.
CREATE OR REPLACE FUNCTION public.pagos_filtro_codigo_chat()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_comprador uuid;
  v_vendedor  uuid;
  v_ordenes   uuid[];
  v_digitos   text;
  v_llave     text;
  v_orden     uuid;
  v_hmac      text;
  v_hallada   uuid;
  i           integer;
BEGIN
  BEGIN
    IF NEW.message_type IS DISTINCT FROM 'user_text' OR NEW.texto IS NULL THEN
      RETURN NEW;
    END IF;
    SELECT c.comprador_id, c.vendedor_id INTO v_comprador, v_vendedor
      FROM public.chats c WHERE c.id = NEW.chat_id;
    IF v_comprador IS NULL OR v_vendedor IS NULL THEN
      RETURN NEW;
    END IF;
    SELECT array_agg(o.id ORDER BY o.id) INTO v_ordenes
      FROM public.ordenes_pago o
      JOIN public.ordenes_codigo_entrega ce ON ce.orden_id = o.id
     WHERE o.estado = 'autorizada'
       AND ce.codigo_hmac IS NOT NULL AND ce.vence_at > now()
       AND ((o.buyer_id = v_comprador AND o.seller_id = v_vendedor)
         OR (o.buyer_id = v_vendedor AND o.seller_id = v_comprador));
    IF v_ordenes IS NULL THEN
      RETURN NEW;
    END IF;

    v_digitos := left(regexp_replace(
      translate(NEW.texto,
        chr(65296) || chr(65297) || chr(65298) || chr(65299) || chr(65300)
          || chr(65301) || chr(65302) || chr(65303) || chr(65304) || chr(65305),
        '0123456789'),
      '[^0-9]', '', 'g'), 200);
    IF char_length(v_digitos) < 6 THEN
      RETURN NEW;
    END IF;

    SELECT s.decrypted_secret INTO v_llave
      FROM vault.decrypted_secrets s WHERE s.name = 'pagos_codigo_llave';

    <<ventanas>>
    FOREACH v_orden IN ARRAY v_ordenes LOOP
      SELECT ce.codigo_hmac INTO v_hmac FROM public.ordenes_codigo_entrega ce WHERE ce.orden_id = v_orden;
      FOR i IN 1 .. char_length(v_digitos) - 5 LOOP
        IF public.pagos_hmac_codigo(v_orden, substr(v_digitos, i, 6), v_llave) = v_hmac THEN
          v_hallada := v_orden;
          EXIT ventanas;
        END IF;
      END LOOP;
    END LOOP;
    IF v_hallada IS NULL THEN
      RETURN NEW;
    END IF;

    -- Primero se tapa: si lo que sigue falla, el mensaje sale tapado de todos modos.
    NEW.texto := 'C' || chr(243) || 'digo oculto: nunca compartas tu c' || chr(243)
      || 'digo de Pago al recibir.';
    -- Mismo orden de candados que validar_codigo_entrega y revelar_codigo_entrega
    -- (primero el chat, luego el codigo), para no trabarse con ellas.
    PERFORM 1 FROM public.chats c WHERE c.id = NEW.chat_id FOR UPDATE;
    UPDATE public.ordenes_codigo_entrega SET congelado = true WHERE orden_id = v_hallada;
    INSERT INTO public.ordenes_historial (orden_id, de, a, evento, actor_id, datos)
    VALUES (v_hallada, NULL, NULL, 'codigo_en_chat', NEW.autor_id, jsonb_build_object('mensaje', NEW.id));
    RETURN NEW;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'pagos_filtro_codigo_chat %', SQLSTATE;
    RETURN NEW;
  END;
END
$$;

-- CREATE OR REPLACE conserva los permisos: son internas, sin EXECUTE para nadie.
DO $verify$
DECLARE
  f   text;
  rol text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.pagos_aviso_chat(uuid, text)', 'public.pagos_filtro_codigo_chat()'] LOOP
    FOREACH rol IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
      IF has_function_privilege(rol, f, 'EXECUTE') THEN
        RAISE EXCEPTION 'pagos: % puede ejecutar %', rol, f;
      END IF;
    END LOOP;
    IF (SELECT NOT p.prosecdef OR p.proconfig IS NULL OR NOT ('search_path=""' = ANY (p.proconfig))
          FROM pg_catalog.pg_proc p WHERE p.oid = f::regprocedure) THEN
      RAISE EXCEPTION 'pagos: % sin SECURITY DEFINER o sin search_path vacio', f;
    END IF;
  END LOOP;
END
$verify$;
