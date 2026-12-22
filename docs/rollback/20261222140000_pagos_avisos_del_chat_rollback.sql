-- Reversion de 20261222140000_pagos_avisos_del_chat. Se corre a mano, como postgres.
--
-- Devuelve pagos_aviso_chat al cuerpo de 20261217090100 y pagos_filtro_codigo_chat al de 20261217090500, y quita el
-- tipo de alerta aviso_fallido.
--
-- Sin BEGIN/COMMIT a proposito: scripts/test-pago-al-recibir-sql.ts la corre dentro de su propia
-- transaccion. En psql, envolverla en BEGIN; ... COMMIT;.

SET LOCAL lock_timeout = '5s';

-- FRENO. El cuerpo de pagos_aviso_chat que repone solo conoce dos avisos y con otro lanza un error. Mientras
-- pagos_cambiar_estado pida los de 20261223220000, ese error frenaria las cancelaciones, los reclamos y los plazos de
-- un pago: primero va la reversa de esa migracion.
DO $freno$
BEGIN
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
       WHERE p.oid = to_regprocedure('public.pagos_cambiar_estado(uuid, text, text, text, uuid, jsonb)'))
     IS DISTINCT FROM '58cd53ab4bad77d3c73acc0943e0637f' THEN
    RAISE EXCEPTION 'pagos: primero la reversa de 20261223220000. No se deshace nada.';
  END IF;
END
$freno$;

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

  INSERT INTO public.messages (chat_id, autor_id, texto, sale_confirmation_id, message_type)
  VALUES (v_orden.chat_id, v_autor, v_texto, v_orden.sale_confirmation_id, p_tipo)
  ON CONFLICT (sale_confirmation_id, message_type)
    WHERE message_type IN ('pago_apartado', 'pago_cobrado') AND sale_confirmation_id IS NOT NULL
  DO NOTHING;
END
$$;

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

    -- Mismo orden de candados que validar_codigo_entrega y revelar_codigo_entrega
    -- (primero el chat, luego el codigo), para no trabarse con ellas.
    PERFORM 1 FROM public.chats c WHERE c.id = NEW.chat_id FOR UPDATE;
    UPDATE public.ordenes_codigo_entrega SET congelado = true WHERE orden_id = v_hallada;
    INSERT INTO public.ordenes_historial (orden_id, de, a, evento, actor_id, datos)
    VALUES (v_hallada, NULL, NULL, 'codigo_en_chat', NEW.autor_id, jsonb_build_object('mensaje', NEW.id));
    NEW.texto := 'C' || chr(243) || 'digo oculto: nunca compartas tu c' || chr(243)
      || 'digo de Pago al recibir.';
    RETURN NEW;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'pagos_filtro_codigo_chat %', SQLSTATE;
    RETURN NEW;
  END;
END
$$;

-- Las alertas aviso_fallido que haya se guardan atendidas, como inconsistencia: abiertas podrian chocar con otra de la
-- misma orden.
UPDATE public.pagos_alertas
   SET tipo = 'inconsistencia', atendida_at = coalesce(atendida_at, now()),
       nota = concat_ws(' | ', nota, 'era aviso_fallido')
 WHERE tipo = 'aviso_fallido';

ALTER TABLE public.pagos_alertas
  DROP CONSTRAINT pagos_alertas_tipo_check,
  ADD CONSTRAINT pagos_alertas_tipo_check CHECK (tipo IN (
    'fuera_de_banda', 'captura_fallida', 'captura_atascada', 'operacion_atascada',
    'anulacion_fallida', 'reembolso_fallido', 'autorizacion_vencida',
    'autorizacion_por_vencer', 'vendedor_suspendido', 'contracargo', 'reclamo_abierto',
    'evento_atascado', 'trabajador_sin_latido', 'inconsistencia'));
