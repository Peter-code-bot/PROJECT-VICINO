-- Ventas del chat: confirmar sigue la misma regla de bloqueo que iniciar la venta y que solicitar la compra.
--
--   confirmar_venta(confirmación)
--       Con un bloqueo entre las dos personas, en cualquier sentido, contesta PT404 y no cambia nada. Solo cuando
--       confirmar cambiaría algo: a lo que ya estaba confirmado o completado le contesta lo de siempre.
--
-- Qué NO cambia: cancelar, que sigue permitido con un bloqueo; una cuenta suspendida, que conserva confirmar y cancelar
-- sus tratos previos; una venta con Pago al recibir, que la cierra el cobro; el orden en que se toman las filas (chat,
-- venta, producto), los permisos, ni ninguna fila.
--
-- ORDEN CON LA WEB: da igual. La app ya lo revisa antes de llamar, y enseña lo mismo cuando lo contesta la base.
-- Se puede repetir. Sin BEGIN/COMMIT: la transacción la pone quien la aplica.
-- Reversión: docs/rollback/20261231001000_confirmar_venta_con_bloqueo_rollback.sql
-- Prueba: scripts/test-confirmar-venta-con-bloqueo-sql.ts y scripts/test-confirmar-venta-dos-conexiones.ts

SET LOCAL lock_timeout = '5s';

-- FRENO. La función es la conocida, la vigente o la de este archivo, y está lo que usa: sin eso, confirmar fallaría siempre.
DO $freno$
DECLARE
  v_md5 text := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
                  WHERE p.oid = to_regprocedure('public.confirmar_venta(uuid)'));
BEGIN
  IF v_md5 IS NULL OR v_md5 NOT IN ('71ec1dba4fca998e53a10d251e64972b', '093a52ae644728d4c8572d45a330efcb') THEN
    RAISE EXCEPTION 'FRENO: confirmar_venta no es la conocida (md5 %). No se aplica nada.', coalesce(v_md5, 'no existe');
  END IF;
  IF to_regprocedure('vicino_guard.bloqueados_conmigo()') IS NULL
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns c
                     WHERE c.table_schema = 'public' AND c.table_name = 'sale_confirmations' AND c.column_name = 'modo_cobro') THEN
    RAISE EXCEPTION 'FRENO: falta vicino_guard.bloqueados_conmigo o sale_confirmations.modo_cobro. No se aplica nada.';
  END IF;
END
$freno$;

-- Cuerpo de 20260925010000, con la revisión del bloqueo.
CREATE OR REPLACE FUNCTION public.confirmar_venta(p_confirmacion_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS $fn$
DECLARE
  v_actor uuid := (SELECT auth.uid());
  v_venta public.sale_confirmations%ROWTYPE;
  v_chat_id uuid;
  v_otro uuid;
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
  -- La misma regla de bloqueo que iniciar la venta: con uno, en cualquier sentido, ya solo se puede cancelar. Se mira
  -- con el chat y la venta tomados, para que cuente el que entró mientras se esperaban. Una venta con Pago al recibir
  -- la cierra el cobro.
  v_otro := CASE WHEN v_actor = v_venta.buyer_id THEN v_venta.seller_id ELSE v_venta.buyer_id END;
  IF v_venta.modo_cobro = 'directo' AND v_otro = ANY(vicino_guard.bloqueados_conmigo()) THEN
    RAISE EXCEPTION 'Chat no disponible' USING ERRCODE = 'PT404';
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

COMMENT ON FUNCTION public.confirmar_venta(uuid) IS
  'Confirma el lado de quien llama en una venta del chat, y la completa si el otro ya habia confirmado. Con un bloqueo entre las dos personas contesta PT404 y no cambia nada; cancelar sigue permitido. Repetir una confirmacion contesta alreadyConfirmed.';

REVOKE ALL ON FUNCTION public.confirmar_venta(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirmar_venta(uuid) TO authenticated;

DO $verifica$
BEGIN
  -- El dueño tiene que ser el de las tablas: con otro, la función vería solo lo que ve quien la llama.
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                  WHERE p.oid = 'public.confirmar_venta(uuid)'::regprocedure AND p.prosecdef
                    AND p.proconfig = ARRAY['search_path=public, pg_temp'] AND md5(replace(p.prosrc, chr(13), '')) = '093a52ae644728d4c8572d45a330efcb'
                    AND p.proowner = ALL (SELECT c.relowner FROM pg_catalog.pg_class c
                                           WHERE c.oid IN ('public.sale_confirmations'::regclass, 'public.chats'::regclass, 'public.messages'::regclass)))
     OR has_function_privilege('anon', 'public.confirmar_venta(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.confirmar_venta(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'confirmar_venta no quedó como debe';
  END IF;
END
$verifica$;

NOTIFY pgrst, 'reload schema';
