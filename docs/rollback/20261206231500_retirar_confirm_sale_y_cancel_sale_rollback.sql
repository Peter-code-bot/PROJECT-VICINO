-- Reversion de 20261206231500_retirar_confirm_sale_y_cancel_sale.sql
--
-- Vuelve a crear public.confirm_sale(uuid) y public.cancel_sale(uuid, text)
-- tal como estaban en produccion el 6-dic-2026 (texto de pg_get_functiondef),
-- con los mismos permisos que tenian: dueno postgres, EXECUTE para
-- authenticated y service_role, y nada para PUBLIC ni anon. Solo tiene
-- sentido si el retiro rompiera algo. En produccion los cuerpos tenian
-- finales de linea CRLF; aqui van con LF (.gitattributes), lo que no cambia
-- lo que hacen.
--
-- Correr en el SQL Editor como postgres. No toca filas. Despues, si se quiere
-- volver a aplicar la migracion con scripts/apply-migration.mjs, hay que borrar
-- su fila del ledger (la herramienta se niega a reaplicar una version):
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261206231500';

CREATE OR REPLACE FUNCTION public.confirm_sale(p_sale_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_actor uuid := (SELECT auth.uid()); v_buyer uuid; v_seller uuid; v_status sale_status;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  SELECT buyer_id, seller_id, status INTO v_buyer, v_seller, v_status
    FROM sale_confirmations WHERE id = p_sale_id;
  IF v_buyer IS NULL THEN RAISE EXCEPTION 'sale not found'; END IF;
  IF v_status <> 'pending_confirmation' THEN RAISE EXCEPTION 'sale no esta pendiente (estado: %)', v_status; END IF;
  IF v_actor = v_buyer THEN
    UPDATE sale_confirmations SET buyer_confirmed = true, buyer_confirmed_at = NOW() WHERE id = p_sale_id;
  ELSIF v_actor = v_seller THEN
    UPDATE sale_confirmations SET seller_confirmed = true, seller_confirmed_at = NOW() WHERE id = p_sale_id;
  ELSE
    RAISE EXCEPTION 'forbidden: no eres participante de esta venta';
  END IF;
END;
$function$;

ALTER FUNCTION public.confirm_sale(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.confirm_sale(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.confirm_sale(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.cancel_sale(p_sale_id uuid, p_reason text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_actor uuid := (SELECT auth.uid()); v_buyer uuid; v_seller uuid; v_status sale_status;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  SELECT buyer_id, seller_id, status INTO v_buyer, v_seller, v_status
    FROM sale_confirmations WHERE id = p_sale_id;
  IF v_buyer IS NULL THEN RAISE EXCEPTION 'sale not found'; END IF;
  IF v_actor <> v_buyer AND v_actor <> v_seller THEN
    RAISE EXCEPTION 'forbidden: no eres participante de esta venta';
  END IF;
  IF v_status <> 'pending_confirmation' THEN RAISE EXCEPTION 'sale no cancelable (estado: %)', v_status; END IF;
  UPDATE sale_confirmations
    SET status = 'cancelled', cancelled_by = v_actor, cancelled_at = NOW(), cancel_reason = p_reason
    WHERE id = p_sale_id;
END;
$function$;

ALTER FUNCTION public.cancel_sale(uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.cancel_sale(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cancel_sale(uuid, text) TO authenticated, service_role;
