-- Pago al recibir: la respuesta a un reclamo llega al chat de quien compro.
--
-- Cuando el vendedor responde, la base escribe un aviso en el chat de la venta, como los demas avisos del pago. El
-- autor es el vendedor: el no leido y el aviso al telefono son del comprador, y el chat que tenga abierto vuelve a leer
-- el pago. El aviso no lleva la respuesta: esa se lee en la tarjeta del pago.
--
--   pagos_aviso_chat         conoce el aviso pago_reclamo_respondido.
--   responder_reclamo_orden  lo escribe despues de guardar la respuesta. Quien puede responder, hasta cuando y cuantas
--                            veces no cambia.
--
-- ORDEN CON LA WEB: ninguno. La web ensena cualquier aviso pago_* con el texto que escribe la base.
--
-- FRENO. Parte de los cuerpos de 20261223220000 (pagos_aviso_chat) y 20261217090200 (responder_reclamo_orden). Si los
-- vivos son otros, se detiene sin aplicar nada: hay que rehacer el cambio sobre la definicion viva. Los que deja esta
-- migracion tambien pasan: se puede repetir.
--
-- Sin BEGIN/COMMIT: scripts/apply-migration.mjs envuelve el archivo.
-- Reversion: docs/rollback/20261227000900_pagos_aviso_de_respuesta_rollback.sql

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v     record;
  v_md5 text;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('public.pagos_aviso_chat(uuid, text)', '88eaff21b72b6a1ec892a66c525ad378', 'c103f85a05f6187df621f806afd27219'),
      ('public.responder_reclamo_orden(uuid, text)', '15ba3982c5a4f384db639aa9799bfa76', '044e94dc3991ca1c96d91dd927cb6cc6')
    ) t(funcion, antes, ahora)
  LOOP
    v_md5 := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
               WHERE p.oid = to_regprocedure(v.funcion));
    IF v_md5 IS NULL OR v_md5 NOT IN (v.antes, v.ahora) THEN
      RAISE EXCEPTION 'pagos: el cuerpo vivo de % no es el revisado (md5 %). No se aplica nada.', v.funcion, v_md5;
    END IF;
  END LOOP;
END
$freno$;

-- Aviso centrado en el chat de la venta (B6). Sin chat, sin venta, con el chat borrado o con un bloqueo entre las
-- partes no hace nada. Lo llaman pagos_cambiar_estado y responder_reclamo_orden dentro de su transaccion: por eso su
-- fallo no sale de aqui.
--
--   Aviso                      Autor       Cuando
--   pago_apartado              comprador   el banco aparta el monto; uno por venta
--   pago_cobrado               vendedor    se cobra; uno por venta
--   pago_cancelado_comprador   comprador   el comprador cancela
--   pago_cancelado_vendedor    vendedor    el vendedor cancela
--   pago_vencido               comprador   se acaba el plazo de entrega: el vendedor ya no debe entregar
--   pago_cancelado             comprador   lo cierra otra cosa (la autorizacion vencida, un admin): lo mismo
--   pago_reclamo               comprador   el comprador abre un reclamo
--   pago_reclamo_respondido    vendedor    el vendedor responde ese reclamo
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
    WHEN p_tipo = 'pago_reclamo_respondido' THEN
      'el vendedor respondi' || chr(243) || ' al reclamo. Su respuesta est' || chr(225) || ' en la tarjeta del pago.'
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
  v_autor := CASE WHEN p_tipo IN ('pago_cobrado', 'pago_cancelado_vendedor', 'pago_reclamo_respondido',
                                  'pago_en_revision', 'pago_resuelto')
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

-- El vendedor responde el reclamo una vez y en plazo; el comprador recibe el aviso en su chat.
CREATE OR REPLACE FUNCTION public.responder_reclamo_orden(p_reclamo_id uuid, p_respuesta text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor   uuid;
  v_orden   uuid;
  v_reclamo public.ordenes_reclamos%ROWTYPE;
  v_resp    text;
BEGIN
  v_actor := (SELECT auth.uid());
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'pagos: sin sesion' USING ERRCODE = '42501', HINT = 'no_autorizado';
  END IF;
  SELECT r.orden_id INTO v_orden FROM public.ordenes_reclamos r
    JOIN public.ordenes_pago o ON o.id = r.orden_id
   WHERE r.id = p_reclamo_id AND o.seller_id = v_actor;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'pagos: reclamo no disponible' USING ERRCODE = 'PT404', HINT = 'reclamo_no_disponible';
  END IF;

  IF (public.pagos_bloquear_orden(v_orden)).seller_id IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'pagos: reclamo no disponible' USING ERRCODE = 'PT404', HINT = 'reclamo_no_disponible';
  END IF;
  SELECT * INTO v_reclamo FROM public.ordenes_reclamos r WHERE r.id = p_reclamo_id FOR UPDATE;
  IF v_reclamo.estado <> 'abierto' THEN
    RAISE EXCEPTION 'pagos: reclamo cerrado' USING ERRCODE = 'PT409', HINT = 'reclamo_cerrado';
  END IF;
  IF v_reclamo.respuesta IS NOT NULL THEN
    RAISE EXCEPTION 'pagos: ya respondido' USING ERRCODE = 'PT409', HINT = 'reclamo_ya_respondido';
  END IF;
  IF v_reclamo.responder_hasta IS NOT NULL AND now() > v_reclamo.responder_hasta THEN
    RAISE EXCEPTION 'pagos: fuera de plazo' USING ERRCODE = 'PT409', HINT = 'respuesta_fuera_de_plazo';
  END IF;
  v_resp := btrim(p_respuesta);
  IF v_resp IS NULL OR char_length(v_resp) NOT BETWEEN 10 AND 1000 THEN
    RAISE EXCEPTION 'pagos: respuesta invalida' USING ERRCODE = 'PT422', HINT = 'respuesta_invalida';
  END IF;

  UPDATE public.ordenes_reclamos SET respuesta = v_resp, respondido_at = now() WHERE id = p_reclamo_id;
  INSERT INTO public.ordenes_historial (orden_id, de, a, evento, actor_id)
  VALUES (v_orden, NULL, NULL, 'reclamo.respondido', v_actor);
  -- Si el aviso falla, la respuesta queda igual (pagos_aviso_chat).
  PERFORM public.pagos_aviso_chat(v_orden, 'pago_reclamo_respondido');
END
$$;

REVOKE ALL ON FUNCTION public.pagos_aviso_chat(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.responder_reclamo_orden(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.responder_reclamo_orden(uuid, text) TO authenticated;

DO $verify$
DECLARE
  v   record;
  rol text;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('public.pagos_aviso_chat(uuid, text)', NULL),
      ('public.responder_reclamo_orden(uuid, text)', 'authenticated')
    ) t(funcion, quien)
  LOOP
    FOREACH rol IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
      IF has_function_privilege(rol, v.funcion, 'EXECUTE') IS DISTINCT FROM (rol IS NOT DISTINCT FROM v.quien) THEN
        RAISE EXCEPTION 'pagos: permiso inesperado de % en %', rol, v.funcion;
      END IF;
    END LOOP;
    IF (SELECT NOT p.prosecdef OR p.proconfig IS NULL OR NOT ('search_path=""' = ANY (p.proconfig))
          FROM pg_catalog.pg_proc p WHERE p.oid = v.funcion::regprocedure) THEN
      RAISE EXCEPTION 'pagos: % sin SECURITY DEFINER o sin search_path vacio', v.funcion;
    END IF;
  END LOOP;
END
$verify$;
