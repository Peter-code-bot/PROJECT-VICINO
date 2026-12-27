-- Reversión de 20261231000300_pagos_avisos_a_las_dos_partes. Se corre a mano, como postgres.
--
-- Devuelve pagos_aviso_chat al cuerpo de 20261227000900 y quita lo que agregó: el aviso vuelve a sonarle a una sola de
-- las dos personas, y la disputa del banco vuelve a decir «este pago está en revisión». Lo ya escrito en el chat y en la
-- campana se queda. La web no se toca.
--
-- Primero va la de 20261231000500, que también usa pagos_avisar_a.
--
-- Sin BEGIN/COMMIT a propósito: scripts/test-pago-al-recibir-sql.ts la corre dentro de su propia transacción. Fuera de
-- las pruebas va siempre envuelta en BEGIN; ... COMMIT;, con la fila 20261231000300 de
-- supabase_migrations.schema_migrations quitada en la misma transacción: sin eso la migración no se puede volver a
-- aplicar con scripts/apply-migration.mjs.

SET LOCAL lock_timeout = '5s';

DO $orden$
BEGIN
  IF to_regprocedure('public.pagos_avisar_de_alerta()') IS NOT NULL THEN
    RAISE EXCEPTION 'pagos: primero la reversa de 20261231000500 (pagos_avisar_de_alerta usa pagos_avisar_a)';
  END IF;
END
$orden$;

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

DROP TRIGGER IF EXISTS pagos_avisar_de_disputa ON public.pagos_contracargos;
DROP FUNCTION IF EXISTS public.pagos_avisar_de_disputa();
DROP FUNCTION IF EXISTS public.pagos_avisar_a(uuid, text, text, text, jsonb, text);

NOTIFY pgrst, 'reload schema';
