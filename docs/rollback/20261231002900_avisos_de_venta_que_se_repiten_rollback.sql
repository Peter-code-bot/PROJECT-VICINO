-- Reversión de 20261231002900_avisos_de_venta_que_se_repiten.sql.
--
-- Cada propuesta de venta vuelve a sumar su aviso en la campana, y el de una venta sin chat abre la lista. No hay que publicar
-- nada antes ni después. Los avisos que ya se juntaron se quedan como están.
--
-- Se corre a mano como postgres, entera: el BEGIN y el COMMIT la hacen una sola transacción. Se puede correr dos veces.

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $antes$
DECLARE
  v_md5 text := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
                  WHERE p.oid = to_regprocedure('public.notify_sale_confirmation_created()'));
BEGIN
  IF v_md5 IS NULL OR v_md5 NOT IN ('1aa340c301854d805f9705369827233f', '9f547c42a6199b253e84aecac87175ce') THEN
    RAISE EXCEPTION 'notify_sale_confirmation_created: el cuerpo vivo no es el revisado (md5 %). No se revierte nada.', coalesce(v_md5, 'no esta');
  END IF;
END
$antes$;

-- La función de 20261222180000, tal cual.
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

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231002900';

COMMIT;
