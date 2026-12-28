-- Proponer y cancelar la misma venta varias veces en un rato no suma un aviso por vuelta en la campana.
--
-- «Confirmación de venta» sigue saliendo con cada venta que alguien propone. Si esa persona ya se la habia propuesto a la
-- misma, de la misma publicacion, en los diez minutos de antes, y la cancelo, no se suma otro: el que ya esta pasa a ser el de
-- la venta nueva, arriba y sin leer. La primera, una de otra publicacion, una con otra persona, la que sigue a un rechazo y la
-- que sigue a una completada tienen siempre el suyo.
--
-- Una venta que no guardo su chat abre el de esas dos personas, si lo tienen.
--
-- La cancelacion sigue la misma regla en la web (apps/web/lib/chat/avisar-venta-cerrada.ts). El telefono, en send-push
-- (supabase/functions/send-push/avisos.ts), se calla desde la tercera del rato. Permisos y disparador quedan igual.
--
-- ORDEN: da igual. Sin send-push nueva, el telefono suena con cada propuesta, como hasta ahora.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261231002900_avisos_de_venta_que_se_repiten_rollback.sql.
-- Prueba: scripts/test-aviso-de-venta-sql.ts.

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v_md5 text := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
                  WHERE p.oid = to_regprocedure('public.notify_sale_confirmation_created()'));
BEGIN
  IF v_md5 IS NULL OR v_md5 NOT IN ('1aa340c301854d805f9705369827233f', '9f547c42a6199b253e84aecac87175ce') THEN
    RAISE EXCEPTION 'notify_sale_confirmation_created: el cuerpo vivo no es el revisado (md5 %). No se aplica nada.', coalesce(v_md5, 'no esta');
  END IF;
END
$freno$;

CREATE OR REPLACE FUNCTION public.notify_sale_confirmation_created()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_initiator_name text;
  v_other_user_id  uuid;
  v_product_name   text;
  v_chat_id        uuid := NEW.chat_id;
  v_anterior       uuid;
  v_mensaje        text;
  v_data           jsonb;
BEGIN
  IF NEW.initiated_by = NEW.buyer_id THEN
    v_other_user_id := NEW.seller_id;
  ELSE
    v_other_user_id := NEW.buyer_id;
  END IF;

  -- Una venta que no guardo su chat abre el de esas dos personas. Hay uno por pareja (idx_chats_pair).
  IF v_chat_id IS NULL THEN
    SELECT c.id INTO v_chat_id FROM public.chats c
     WHERE LEAST(c.comprador_id, c.vendedor_id) = LEAST(NEW.buyer_id, NEW.seller_id)
       AND GREATEST(c.comprador_id, c.vendedor_id) = GREATEST(NEW.buyer_id, NEW.seller_id);
  END IF;

  SELECT public.profile_public_name(p.nombre, p.es_vendedor, p.seller_type, p.nombre_negocio) INTO v_initiator_name
    FROM public.profiles p WHERE p.id = NEW.initiated_by;
  SELECT s.titulo INTO v_product_name FROM public.products_services s WHERE s.id = NEW.product_id;

  v_mensaje := COALESCE(v_initiator_name, 'Alguien') || ' quiere confirmar la venta de "' || COALESCE(v_product_name, 'producto') || '"';
  v_data := jsonb_build_object('sale_id', NEW.id, 'product_id', NEW.product_id, 'chat_id', v_chat_id);

  -- Si esa persona ya se la propuso hace un rato a la misma, de la misma publicacion, y la cancelo, el aviso que ya esta pasa
  -- a ser el de esta: arriba y sin leer. Una que rechazo la otra persona no cuenta, ni una que se completo.
  SELECT v.id INTO v_anterior FROM public.sale_confirmations v
   WHERE v.buyer_id = NEW.buyer_id AND v.seller_id = NEW.seller_id AND v.product_id = NEW.product_id
     AND v.initiated_by = NEW.initiated_by AND v.cancelled_by = NEW.initiated_by AND v.status = 'cancelled'
     AND v.created_at > NEW.created_at - interval '10 minutes' AND v.id <> NEW.id
   ORDER BY v.created_at DESC
   LIMIT 1;
  IF v_anterior IS NOT NULL THEN
    UPDATE public.notifications n
       SET mensaje = v_mensaje, data = v_data, leida = false, created_at = now()
     WHERE n.user_id = v_other_user_id AND n.tipo = 'sale_confirmation' AND n.titulo = 'Confirmación de venta'
       AND n.data ->> 'sale_id' = v_anterior::text;
    IF FOUND THEN
      RETURN NEW;
    END IF;
  END IF;

  PERFORM public.create_notification(v_other_user_id, 'sale_confirmation', 'Confirmación de venta', v_mensaje, v_data);
  RETURN NEW;
END;
$$;

-- Reemplazar conserva los permisos. Si el texto llego estropeado, por ejemplo por los acentos, se detiene aqui.
DO $verify$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure('public.notify_sale_confirmation_created()') AND p.prosecdef
                    AND md5(replace(p.prosrc, chr(13), '')) = '9f547c42a6199b253e84aecac87175ce' AND p.proconfig @> ARRAY['search_path=""']) THEN
    RAISE EXCEPTION 'notify_sale_confirmation_created: no quedo como se esperaba';
  END IF;
END
$verify$;
