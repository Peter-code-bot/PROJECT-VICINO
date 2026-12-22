-- La campana abre el chat de la venta que hay que confirmar.
--
-- apps/web/lib/notificaciones/destino.ts lleva a /chat/<id> cuando el aviso trae chat_id, y
-- si no, a la lista de chats. notify_sale_confirmation_created guardaba solo sale_id y
-- product_id; desde aqui guarda tambien el chat_id de la venta.
--
-- Que NO cambia: a quien avisa, el texto, el aviso del telefono (busca el chat por la
-- venta), los permisos ni el disparador. Los avisos ya guardados siguen yendo a la lista, y
-- los de una venta sin chat tambien.
--
-- Orden con la app: cualquiera. La campana ya lee chat_id.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261222180000_aviso_de_venta_abre_su_chat_rollback.sql
-- Prueba: scripts/test-aviso-de-venta-sql.ts

-- 20261003213000 reescribio esta funcion dentro de la base: su cuerpo vigente ya no es el de
-- 20260411000002, y de el parte el de abajo (la reversion lo guarda). md5 sin espacios del
-- vigente el 22-dic-2026 y del nuevo; con cualquier otro se detiene.
DO $preflight$
DECLARE
  v_cuerpo text;
BEGIN
  SELECT md5(regexp_replace(p.prosrc, '\s+', '', 'g')) INTO v_cuerpo
    FROM pg_proc p
   WHERE p.oid = to_regprocedure('public.notify_sale_confirmation_created()');
  IF v_cuerpo IS NULL
     OR v_cuerpo NOT IN ('430e9630c5ad6268280e671afa72c5cf', '6e892bdcc3af2add405963604e4b9fec') THEN
    RAISE EXCEPTION 'notify_sale_confirmation_created no es la conocida (%): parte de su cuerpo vivo y rehaz esta migracion',
      coalesce(v_cuerpo, 'no existe');
  END IF;
END
$preflight$;

CREATE OR REPLACE FUNCTION public.notify_sale_confirmation_created()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_initiator_name TEXT;
  v_other_user_id UUID;
  v_product_name TEXT;
BEGIN
  IF NEW.initiated_by = NEW.buyer_id THEN
    v_other_user_id := NEW.seller_id;
  ELSE
    v_other_user_id := NEW.buyer_id;
  END IF;

  SELECT public.profile_public_name(nombre, es_vendedor, seller_type, nombre_negocio) INTO v_initiator_name FROM profiles WHERE id = NEW.initiated_by;
  SELECT titulo INTO v_product_name FROM products_services WHERE id = NEW.product_id;

  PERFORM create_notification(
    v_other_user_id,
    'sale_confirmation',
    'Confirmación de venta',
    COALESCE(v_initiator_name, 'Alguien') || ' quiere confirmar la venta de "' || COALESCE(v_product_name, 'producto') || '"',
    jsonb_build_object('sale_id', NEW.id, 'product_id', NEW.product_id, 'chat_id', NEW.chat_id)
  );
  RETURN NEW;
END;
$$;

-- Si el texto llego estropeado, por ejemplo por los acentos, se detiene aqui.
DO $verify$
BEGIN
  IF (SELECT md5(regexp_replace(p.prosrc, '\s+', '', 'g')) FROM pg_proc p
       WHERE p.oid = 'public.notify_sale_confirmation_created()'::regprocedure) <> '6e892bdcc3af2add405963604e4b9fec' THEN
    RAISE EXCEPTION 'notify_sale_confirmation_created no quedo como se espera';
  END IF;
END
$verify$;
