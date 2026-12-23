-- Reversion de 20261223220000_pagos_avisos_de_cambios. Se corre a mano, como postgres.
--
-- Devuelve pagos_cambiar_estado al cuerpo de 20261217090100 y pagos_aviso_chat al de 20261222140000, en ese orden: el
-- aviso nuevo le sirve al cambio de estado viejo, y al reves no. Los avisos ya escritos se quedan en su chat, con su
-- texto.
--
-- Sin BEGIN/COMMIT a proposito: scripts/test-pago-al-recibir-sql.ts la corre dentro de su propia transaccion. Fuera de
-- las pruebas va siempre envuelta en BEGIN; ... COMMIT;, con la fila 20261223220000 de
-- supabase_migrations.schema_migrations quitada en la misma transaccion: sin eso la migracion no se puede volver a
-- aplicar con scripts/apply-migration.mjs.

SET LOCAL lock_timeout = '5s';

-- FRENO. El cuerpo de pagos_aviso_chat que repone solo conoce dos avisos y con otro lanza un error. Mientras
-- responder_reclamo_orden pida el de 20261227000900, ese error frenaria la respuesta del vendedor: primero va la
-- reversa de esa migracion.
DO $freno$
BEGIN
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
       WHERE p.oid = to_regprocedure('public.responder_reclamo_orden(uuid, text)'))
     IS DISTINCT FROM '15ba3982c5a4f384db639aa9799bfa76' THEN
    RAISE EXCEPTION 'pagos: primero la reversa de 20261227000900. No se deshace nada.';
  END IF;
END
$freno$;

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

  IF p_a = 'autorizada' THEN
    PERFORM public.pagos_aviso_chat(p_orden_id, 'pago_apartado');
  ELSIF p_a = 'cobrada' THEN
    PERFORM public.pagos_aviso_chat(p_orden_id, 'pago_cobrado');
  END IF;

  RETURN v_orden;
END
$$;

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
