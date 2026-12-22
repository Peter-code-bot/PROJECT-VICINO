-- Pago al recibir: el chat avisa de lo que le pasa a un pago despues de apartarse.
--
-- Solo habia aviso al apartar y al cobrar. Una cancelacion, un plazo vencido, un reclamo, una disputa del banco y su
-- resolucion cambiaban el pago sin que la otra persona se enterara: el vendedor podia ir a entregar una venta
-- cancelada, o dejar pasar el plazo para responder un reclamo.
--
--   pagos_aviso_chat      suma los avisos nuevos. El push y el no leido de un mensaje son de quien no es su autor,
--                         asi que el autor es la parte que ya lo sabe. Si no lo hizo ninguna de las dos, la otra lo
--                         ve al abrir el chat. No son unicos: una orden puede entrar a revision mas de una vez.
--   pagos_cambiar_estado  elige el aviso por la transicion y el evento. Una orden que nunca se pago no avisa.
--
-- Lo demas queda igual: entre personas bloqueadas no se escribe nada, y un aviso que falla no frena el pago.
--
-- FRENO. Parte de los cuerpos de 20261222140000 (pagos_aviso_chat) y 20261217090100 (pagos_cambiar_estado). Si los
-- vivos son otros, se detiene sin aplicar nada: hay que rehacer el cambio sobre la definicion viva.
--
-- Sin BEGIN/COMMIT: scripts/apply-migration.mjs envuelve el archivo.
-- Reversion: docs/rollback/20261223220000_pagos_avisos_de_cambios_rollback.sql

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v     record;
  v_md5 text;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('public.pagos_aviso_chat(uuid, text)', '2c98276ac0cce848dcdb5dbb3b9cb011'),
      ('public.pagos_cambiar_estado(uuid, text, text, text, uuid, jsonb)', '58cd53ab4bad77d3c73acc0943e0637f')
    ) t(funcion, esperado)
  LOOP
    v_md5 := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
               WHERE p.oid = to_regprocedure(v.funcion));
    IF v_md5 IS DISTINCT FROM v.esperado THEN
      RAISE EXCEPTION 'pagos: el cuerpo vivo de % no es el revisado (md5 %). No se aplica nada.', v.funcion, v_md5;
    END IF;
  END LOOP;
END
$freno$;

-- Aviso centrado en el chat de la venta (B6). Sin chat, sin venta, con el chat borrado o con un bloqueo entre las
-- partes no hace nada. Lo llama pagos_cambiar_estado dentro de la transaccion del pago: por eso su fallo no sale de
-- aqui.
--
--   Aviso                      Autor       Cuando
--   pago_apartado              comprador   el banco aparta el monto; uno por venta
--   pago_cobrado               vendedor    se cobra; uno por venta
--   pago_cancelado_comprador   comprador   el comprador cancela
--   pago_cancelado_vendedor    vendedor    el vendedor cancela
--   pago_vencido               comprador   se acaba el plazo de entrega: el vendedor ya no debe entregar
--   pago_cancelado             comprador   lo cierra otra cosa (la autorizacion vencida, un admin): lo mismo
--   pago_reclamo               comprador   el comprador abre un reclamo
--   pago_contracargo_abierto   comprador   lo disputa con su banco
--   pago_contracargo           comprador   el banco resuelve esa disputa
--   pago_en_revision           vendedor    el pago se mueve por fuera de VICINO, desde su cuenta de cobro
--   pago_resuelto              vendedor    termina la revision: el comprador, que reclamo, espera el resultado
CREATE OR REPLACE FUNCTION public.pagos_aviso_chat(p_orden_id uuid, p_tipo text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  -- En futuro: aqui la anulacion apenas se encola, el banco no la ha hecho.
  c_libera CONSTANT text := ' No se cobra nada; el banco liberar' || chr(225) || ' el monto (puede tardar unos d'
    || chr(237) || 'as).';
  v_orden public.ordenes_pago%ROWTYPE;
  v_autor uuid;
  v_texto text;
BEGIN
  SELECT * INTO v_orden FROM public.ordenes_pago WHERE id = p_orden_id;

  v_texto := 'Pago al recibir: ' || CASE
    WHEN p_tipo = 'pago_apartado' THEN
      'el banco apart' || chr(243) || ' el monto. Se cobra cuando el comprador da su c' || chr(243) || 'digo.'
    WHEN p_tipo = 'pago_cobrado' THEN 'cobrado.'
    WHEN p_tipo = 'pago_cancelado_comprador' THEN 'el comprador lo cancel' || chr(243) || '.' || c_libera
    WHEN p_tipo = 'pago_cancelado_vendedor' THEN 'el vendedor lo cancel' || chr(243) || '.' || c_libera
    WHEN p_tipo = 'pago_vencido' THEN 'se acab' || chr(243) || ' el plazo de entrega.' || c_libera
    WHEN p_tipo = 'pago_cancelado' THEN 'el pago se cancel' || chr(243) || '.' || c_libera
    WHEN p_tipo = 'pago_reclamo' THEN
      'el comprador report' || chr(243) || ' un problema. El vendedor puede responder al reclamo en este chat.'
    WHEN p_tipo IN ('pago_contracargo_abierto', 'pago_en_revision') THEN
      'este pago est' || chr(225) || ' en revisi' || chr(243) || 'n.'
    WHEN p_tipo IN ('pago_resuelto', 'pago_contracargo') THEN
      'termin' || chr(243) || ' la revisi' || chr(243) || 'n.' || CASE
        WHEN v_orden.estado = 'reembolsada' THEN ' El dinero regresa al comprador.'
        WHEN v_orden.estado <> 'cobrada' THEN c_libera
        WHEN v_orden.monto_reembolsado > 0 THEN ' El pago queda cobrado y se reembolsaron $'
          || to_char(v_orden.monto_reembolsado / 100.0, 'FM999,990.00') || ' en total.'
        ELSE ' El pago queda cobrado.' END
    END;
  IF v_orden.id IS NULL OR v_orden.chat_id IS NULL OR v_orden.sale_confirmation_id IS NULL THEN
    RETURN;
  END IF;
  v_autor := CASE WHEN p_tipo IN ('pago_cobrado', 'pago_cancelado_vendedor', 'pago_en_revision', 'pago_resuelto')
                  THEN v_orden.seller_id ELSE v_orden.buyer_id END;
  IF v_autor IS NULL OR NOT EXISTS (
       SELECT 1 FROM public.chats c
        WHERE c.id = v_orden.chat_id AND v_autor IN (c.comprador_id, c.vendedor_id)) THEN
    RETURN;
  END IF;

  BEGIN
    -- Un tipo que no conoce es un aviso que falla, no un pago que se detiene.
    IF v_texto IS NULL THEN
      RAISE EXCEPTION 'pagos: aviso desconocido' USING ERRCODE = 'PT422';
    END IF;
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
    -- Con su propia hora: una peticion puede dejar dos avisos, y now() les daria la misma.
    INSERT INTO public.messages (chat_id, autor_id, texto, sale_confirmation_id, message_type, created_at)
    VALUES (v_orden.chat_id, v_autor, v_texto, v_orden.sale_confirmation_id, p_tipo, clock_timestamp())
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

-- Exige estado = p_de y una transicion valida (PT409 estado_no_permite); en_disputa -> cobrada, ademas, algo
-- capturado. Fechas: cerrada_at al entrar a cobrada, cancelada, expirada o reembolsada y NULL al entrar a en_disputa;
-- cobrada_at y reclamo_hasta solo la primera vez. Una fila en la bitacora. La venta cambia solo si sigue
-- pending_confirmation (B2, B17). Al final, el aviso del chat.
CREATE OR REPLACE FUNCTION public.pagos_cambiar_estado(p_orden_id uuid, p_de text, p_a text, p_evento text,
  p_actor uuid DEFAULT NULL, p_datos jsonb DEFAULT '{}'::jsonb)
RETURNS public.ordenes_pago
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_orden    public.ordenes_pago%ROWTYPE;
  v_primera  boolean;
  v_venta    public.sale_confirmations%ROWTYPE;
  v_aviso    text;
BEGIN
  SELECT * INTO v_orden FROM public.ordenes_pago WHERE id = p_orden_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'pagos: orden no disponible' USING ERRCODE = 'PT404', HINT = 'orden_no_disponible';
  END IF;
  IF v_orden.estado IS DISTINCT FROM p_de OR NOT public.pagos_transicion_valida(p_de, p_a)
     OR (p_de = 'en_disputa' AND p_a = 'cobrada' AND v_orden.monto_capturado <= 0) THEN
    RAISE EXCEPTION 'pagos: transicion no permitida' USING ERRCODE = 'PT409', HINT = 'estado_no_permite';
  END IF;

  v_primera := p_a = 'cobrada' AND v_orden.cobrada_at IS NULL;

  UPDATE public.ordenes_pago o
     SET estado         = p_a,
         cerrada_at     = CASE WHEN p_a IN ('cobrada', 'cancelada', 'expirada', 'reembolsada') THEN now()
                               WHEN p_a = 'en_disputa' THEN NULL
                               ELSE o.cerrada_at END,
         cobrada_at     = CASE WHEN v_primera THEN now() ELSE o.cobrada_at END,
         reclamo_hasta  = CASE WHEN v_primera AND o.reclamo_hasta IS NULL
                               THEN now() + CASE o.clase_plazo WHEN 'comida' THEN interval '2 hours'
                                                                ELSE interval '24 hours' END
                               ELSE o.reclamo_hasta END,
         actualizada_at = now()
   WHERE o.id = p_orden_id
  RETURNING * INTO v_orden;

  INSERT INTO public.ordenes_historial (orden_id, de, a, evento, actor_id, datos)
  VALUES (p_orden_id, p_de, p_a, p_evento, p_actor, coalesce(p_datos, '{}'::jsonb));

  IF v_primera THEN
    UPDATE public.pagos_cuentas_vendedor
       SET ventas_protegidas_ok = ventas_protegidas_ok + 1, actualizada_at = now()
     WHERE user_id = v_orden.seller_id;
  END IF;

  -- Efecto en la venta, solo si sigue pendiente. La bandera abre el paso a
  -- pagos_guardia_venta_protegida y se apaga en cuanto termina el UPDATE.
  IF v_orden.sale_confirmation_id IS NOT NULL AND p_a IN ('cobrada', 'cancelada', 'expirada') THEN
    SELECT * INTO v_venta FROM public.sale_confirmations
     WHERE id = v_orden.sale_confirmation_id FOR UPDATE;
    IF FOUND AND v_venta.status = 'pending_confirmation' THEN
      PERFORM set_config('vicino.pagos_sistema', 'on', true);
      IF p_a = 'cobrada' THEN
        UPDATE public.sale_confirmations
           SET buyer_confirmed = true, buyer_confirmed_at = now(), updated_at = now()
         WHERE id = v_venta.id;
      ELSIF p_a = 'cancelada' THEN
        UPDATE public.sale_confirmations
           SET status = 'cancelled', cancelled_at = now(), updated_at = now(),
               cancelled_by = CASE WHEN p_actor IN (v_venta.buyer_id, v_venta.seller_id) THEN p_actor END,
               cancel_reason = 'pago_al_recibir'
         WHERE id = v_venta.id;
      ELSE
        UPDATE public.sale_confirmations
           SET status = 'expired', updated_at = now()
         WHERE id = v_venta.id;
      END IF;
      PERFORM set_config('vicino.pagos_sistema', 'off', true);
    END IF;
  END IF;

  v_aviso := CASE
    -- Un cobro hecho por fuera pasa por autorizada y enseguida entra a revision: ese aviso basta.
    WHEN p_a = 'autorizada' THEN CASE WHEN p_evento <> 'pago.fuera_de_banda' THEN 'pago_apartado' END
    -- Nunca hubo dinero apartado: la tarjeta de la venta ya dice que se cerro.
    WHEN p_de = 'pendiente_pago' THEN NULL
    WHEN p_a = 'cobrada' AND p_de <> 'en_disputa' THEN 'pago_cobrado'
    WHEN p_a = 'en_disputa' AND p_evento = 'reclamo.abierto' THEN 'pago_reclamo'
    WHEN p_a = 'en_disputa' AND p_evento = 'contracargo.abierto' THEN 'pago_contracargo_abierto'
    WHEN p_a = 'en_disputa' THEN 'pago_en_revision'
    WHEN p_a IN ('cobrada', 'reembolsada') OR (p_de = 'en_disputa' AND p_a = 'cancelada') THEN
      CASE WHEN p_evento LIKE 'contracargo.%' THEN 'pago_contracargo' ELSE 'pago_resuelto' END
    WHEN p_a = 'cancelada' THEN CASE
      WHEN p_actor = v_orden.buyer_id THEN 'pago_cancelado_comprador'
      WHEN p_actor = v_orden.seller_id THEN 'pago_cancelado_vendedor'
      WHEN p_evento = 'entrega.vencida' THEN 'pago_vencido'
      ELSE 'pago_cancelado' END
  END;
  IF v_aviso IS NOT NULL THEN
    PERFORM public.pagos_aviso_chat(p_orden_id, v_aviso);
  END IF;

  RETURN v_orden;
END
$$;

-- CREATE OR REPLACE conserva los permisos: son internas, sin EXECUTE para nadie.
DO $verify$
DECLARE
  f   text;
  rol text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.pagos_aviso_chat(uuid, text)',
                           'public.pagos_cambiar_estado(uuid, text, text, text, uuid, jsonb)'] LOOP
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
