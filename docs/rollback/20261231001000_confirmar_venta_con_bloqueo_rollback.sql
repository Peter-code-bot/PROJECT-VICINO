-- Reversión de 20261231001000_confirmar_venta_con_bloqueo.sql.
-- confirmar_venta deja de mirar el bloqueo. La app lo sigue revisando antes de llamar: para quien la usa no cambia nada.
-- No toca filas: lo confirmado sigue confirmado.
-- Se corre entera, a mano, como postgres. Se puede correr dos veces.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v_md5 text := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
                  WHERE p.oid = to_regprocedure('public.confirmar_venta(uuid)'));
BEGIN
  IF v_md5 IS NULL OR v_md5 NOT IN ('71ec1dba4fca998e53a10d251e64972b', '093a52ae644728d4c8572d45a330efcb') THEN
    RAISE EXCEPTION 'FRENO: confirmar_venta cambió después (md5 %). Revierte antes la que la cambió.', coalesce(v_md5, 'no existe');
  END IF;
END
$freno$;

-- El cuerpo de 20260925010000. Los permisos no cambiaron y se conservan.
CREATE OR REPLACE FUNCTION public.confirmar_venta(p_confirmacion_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS $fn$
DECLARE
  v_actor uuid := (SELECT auth.uid());
  v_venta public.sale_confirmations%ROWTYPE;
  v_chat_id uuid;
  v_titulo text;
BEGIN
  -- Una cuenta suspendida conserva confirmar/cancelar tratos previos.
  IF v_actor IS NULL THEN RAISE EXCEPTION 'No autorizado' USING ERRCODE = '42501'; END IF;
  IF p_confirmacion_id IS NULL THEN RAISE EXCEPTION 'Datos invalidos' USING ERRCODE = '22023'; END IF;
  -- Mismo orden de bloqueo que seleccionar/iniciar: chat antes que venta y
  -- producto. El trigger de completar actualiza producto y el mensaje toca
  -- chat; bloquear primero la venta invertiria el orden en dos conexiones.
  SELECT chat_id INTO v_chat_id FROM public.sale_confirmations
    WHERE id = p_confirmacion_id AND v_actor IN (buyer_id, seller_id);
  IF NOT FOUND THEN RAISE EXCEPTION 'Confirmacion no disponible' USING ERRCODE = 'PT404'; END IF;
  IF v_chat_id IS NOT NULL THEN
    PERFORM 1 FROM public.chats WHERE id = v_chat_id FOR UPDATE;
  END IF;
  SELECT * INTO v_venta FROM public.sale_confirmations WHERE id = p_confirmacion_id FOR UPDATE;
  IF NOT FOUND OR v_actor NOT IN (v_venta.buyer_id, v_venta.seller_id) THEN
    RAISE EXCEPTION 'Confirmacion no disponible' USING ERRCODE = 'PT404';
  END IF;
  IF v_venta.status = 'completed' THEN
    RETURN jsonb_build_object('success', true, 'alreadyConfirmed', true, 'chat_id', v_venta.chat_id);
  END IF;
  IF v_venta.status <> 'pending_confirmation' THEN
    RAISE EXCEPTION 'La confirmacion ya no esta pendiente' USING ERRCODE = 'PT409', HINT = 'confirmation_closed';
  END IF;
  IF (v_actor = v_venta.buyer_id AND coalesce(v_venta.buyer_confirmed, false))
     OR (v_actor = v_venta.seller_id AND coalesce(v_venta.seller_confirmed, false)) THEN
    RETURN jsonb_build_object('success', true, 'alreadyConfirmed', true, 'chat_id', v_venta.chat_id);
  END IF;
  IF v_actor = v_venta.buyer_id THEN
    UPDATE public.sale_confirmations SET buyer_confirmed = true, buyer_confirmed_at = now()
      WHERE id = p_confirmacion_id RETURNING * INTO v_venta;
  ELSE
    UPDATE public.sale_confirmations SET seller_confirmed = true, seller_confirmed_at = now()
      WHERE id = p_confirmacion_id RETURNING * INTO v_venta;
  END IF;
  -- complete_sale_on_mutual_confirm ya fijó el estado y los puntos en esta
  -- transaccion. Si falla el mensaje, tambien se revierten esos efectos.
  IF v_venta.status = 'completed' AND v_venta.chat_id IS NOT NULL THEN
    SELECT titulo INTO v_titulo FROM public.products_services WHERE id = v_venta.product_id;
    INSERT INTO public.messages (chat_id, autor_id, texto, publicacion_id, sale_confirmation_id, message_type)
      VALUES (v_venta.chat_id, v_actor,
        chr(9989) || ' ' || chr(161) || 'Venta confirmada en VICINO! "' || coalesce(v_titulo, 'el producto') ||
        '" - $' || to_char(v_venta.precio_acordado, 'FM999,999,990.00') || ' MXN. Deja tu rese' || chr(241) || 'a.',
        v_venta.product_id, v_venta.id, 'sale_confirmed')
      ON CONFLICT (sale_confirmation_id) WHERE message_type = 'sale_confirmed' AND sale_confirmation_id IS NOT NULL
      DO NOTHING;
  END IF;
  RETURN jsonb_build_object('success', true, 'alreadyConfirmed', false, 'chat_id', v_venta.chat_id);
END;
$fn$;

COMMENT ON FUNCTION public.confirmar_venta(uuid) IS NULL;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231001000';
NOTIFY pgrst, 'reload schema';

COMMIT;
