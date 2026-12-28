-- Reversión de 20261231002600_ruta_y_permisos_de_disparadores_y_reglas.sql.
--
-- Las doce funciones se quedan sin ruta fija, las de disparador vuelven a tener el permiso que Supabase da por defecto y las doce
-- reglas se escriben como estaban. No cambia lo que ve o puede hacer nadie.
--
-- Se corre a mano como postgres, entera: el BEGIN y el COMMIT la hacen una sola transacción. Se puede correr dos veces.

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER FUNCTION public.apple_registros_tope() RESET search_path;
ALTER FUNCTION public.auto_confirm_initiator() RESET search_path;
ALTER FUNCTION public.block_audit_log_mutation() RESET search_path;
ALTER FUNCTION public.block_critical_reports_delete() RESET search_path;
ALTER FUNCTION public.check_max_3_categories() RESET search_path;
ALTER FUNCTION public.expire_stale_confirmations() RESET search_path;
ALTER FUNCTION public.generate_product_slug() RESET search_path;
ALTER FUNCTION public.handle_updated_at() RESET search_path;
ALTER FUNCTION public.loyalty_nombre_corto(text) RESET search_path;
ALTER FUNCTION public.loyalty_versiones_inmutables() RESET search_path;
ALTER FUNCTION public.prevent_frozen_update() RESET search_path;
ALTER FUNCTION public.protect_critical_reports_audit_trail() RESET search_path;

GRANT EXECUTE ON FUNCTION
  public.appointments_guard_update(), public.auto_confirm_initiator(), public.auto_hide_on_threshold(),
  public.avanzar_producto_revision_chat(), public.block_audit_log_mutation(), public.block_critical_reports_delete(),
  public.call_send_push_on_appointment(), public.call_send_push_on_booking(), public.call_send_push_on_message(),
  public.call_send_push_on_sale(), public.check_max_3_categories(), public.check_sale_completion(),
  public.contadores_nacen_en_cero(), public.enforce_max_request_categories(), public.exigir_cobertura_operacion(),
  public.generate_product_slug(), public.generate_user_id(), public.guard_sale_confirmation_client_update(),
  public.guard_verification_approval(), public.handle_child_safety_report(), public.handle_new_user(),
  public.handle_sale_cancellation(), public.handle_updated_at(), public.notify_appointment_created(),
  public.notify_new_review(), public.notify_report_created(), public.notify_sale_completed(),
  public.notify_sale_confirmation_created(), public.prevent_frozen_update(),
  public.protect_critical_reports_audit_trail(), public.require_store_name(),
  public.sincronizar_insignia_de_verificacion(), public.sync_reviews_visibility(), public.update_profile_trust_level(),
  public.update_trust_level_from_points()
  TO anon, authenticated;

DO $reglas$
DECLARE
  v        record;
  r        record;
  v_ruta   text := current_setting('search_path');
  v_nombre text;
BEGIN
  -- pg_get_expr escribe los nombres segun la ruta: con esta salen como en la lista.
  PERFORM set_config('search_path', 'public, pg_temp', true);
  FOR v IN SELECT t.*, replace(t.usa, 'auth.uid()', '( SELECT auth.uid() AS uid)') AS usa_nueva,
                  replace(t.revisa, 'auth.uid()', '( SELECT auth.uid() AS uid)') AS revisa_nueva
             FROM (VALUES
      ('public.clics_enlaces_negocio', 'clics_enlaces_negocio_vendedor_lee_los_suyos', 'r',
       $$(auth.uid() = vendedor_id)$$,
       NULL),
      ('public.messages', 'Participants can send messages', 'a',
       NULL,
       $$((auth.uid() = autor_id) AND (NOT vicino_guard.cuenta_suspendida()) AND (EXISTS ( SELECT 1 FROM chats c WHERE ((c.id = messages.chat_id) AND ((auth.uid() = c.comprador_id) OR (auth.uid() = c.vendedor_id))))) AND (clave_idempotencia IS NULL) AND (message_type = 'user_text'::text) AND (sale_confirmation_id IS NULL) AND (intent_status IS NULL) AND (intent_snapshot IS NULL))$$),
      ('public.purchase_request_categories', NULL, 'd',
       $$((auth.uid() IS NOT NULL) AND (EXISTS ( SELECT 1 FROM purchase_requests pr WHERE ((pr.id = purchase_request_categories.request_id) AND (pr.buyer_id = auth.uid())))))$$,
       NULL),
      ('public.purchase_request_categories', 'prc_insert', 'a',
       NULL,
       $$((auth.uid() IS NOT NULL) AND (EXISTS ( SELECT 1 FROM purchase_requests pr WHERE ((pr.id = purchase_request_categories.request_id) AND (pr.buyer_id = auth.uid())))))$$),
      ('public.purchase_request_categories', 'prc_select', 'r',
       $$(EXISTS ( SELECT 1 FROM purchase_requests pr WHERE ((pr.id = purchase_request_categories.request_id) AND ((pr.status = 'open'::request_status) OR (pr.buyer_id = auth.uid())))))$$,
       NULL),
      ('public.purchase_requests', NULL, 'd',
       $$(buyer_id = auth.uid())$$,
       NULL),
      ('public.purchase_requests', 'purchase_requests_insert', 'a',
       NULL,
       $$((auth.uid() IS NOT NULL) AND (buyer_id = auth.uid()) AND (NOT ( SELECT vicino_guard.cuenta_suspendida() AS cuenta_suspendida)))$$),
      ('public.purchase_requests', 'purchase_requests_update', 'w',
       $$(buyer_id = auth.uid())$$,
       $$((buyer_id = auth.uid()) AND (NOT ( SELECT vicino_guard.cuenta_suspendida() AS cuenta_suspendida)))$$),
      ('public.request_responses', NULL, 'd',
       $$(seller_id = auth.uid())$$,
       NULL),
      ('public.request_responses', 'request_responses_insert', 'a',
       NULL,
       $$((auth.uid() IS NOT NULL) AND (seller_id = auth.uid()) AND (EXISTS ( SELECT 1 FROM purchase_requests pr WHERE ((pr.id = request_responses.request_id) AND (pr.status = 'open'::request_status) AND (pr.expires_at > now()) AND (pr.buyer_id <> auth.uid())))) AND (NOT ( SELECT vicino_guard.cuenta_suspendida() AS cuenta_suspendida)))$$),
      ('public.request_responses', 'request_responses_update', 'w',
       $$(seller_id = auth.uid())$$,
       $$((auth.uid() IS NOT NULL) AND (seller_id = auth.uid()) AND (EXISTS ( SELECT 1 FROM purchase_requests pr WHERE ((pr.id = request_responses.request_id) AND (pr.status = 'open'::request_status) AND (pr.expires_at > now()) AND (pr.buyer_id <> auth.uid())))) AND (NOT ( SELECT vicino_guard.cuenta_suspendida() AS cuenta_suspendida)))$$),
      ('public.reviews', 'Participants can create reviews on completed sales', 'a',
       NULL,
       $$((auth.uid() = reviewer_id) AND (origen = 'venta'::text) AND (NOT vicino_guard.cuenta_suspendida()) AND (NOT (reviewed_id = ANY (vicino_guard.bloqueados_conmigo()))) AND (EXISTS ( SELECT 1 FROM profiles p WHERE ((p.id = reviews.reviewed_id) AND (NOT p.is_hidden)))) AND (EXISTS ( SELECT 1 FROM sale_confirmations s WHERE ((s.id = reviews.sale_confirmation_id) AND (s.status = 'completed'::sale_status) AND (s.product_id = reviews.product_id) AND (((reviews.review_type = 'buyer_to_seller'::review_type) AND (s.buyer_id = auth.uid()) AND (s.seller_id = reviews.reviewed_id)) OR ((reviews.review_type = 'seller_to_buyer'::review_type) AND (s.seller_id = auth.uid()) AND (s.buyer_id = reviews.reviewed_id)))))))$$)
    ) t(tabla, regla, orden, usa, revisa)
  LOOP
    v_nombre := NULL;
    FOR r IN SELECT p.polname, regexp_replace(pg_catalog.pg_get_expr(p.polqual, p.polrelid), '\s+', ' ', 'g') AS usa,
                    regexp_replace(pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid), '\s+', ' ', 'g') AS revisa
               FROM pg_catalog.pg_policy p
              WHERE p.polrelid = v.tabla::regclass AND p.polcmd = v.orden::"char" AND (v.regla IS NULL OR p.polname = v.regla)
    LOOP
      IF (r.usa IS NOT DISTINCT FROM v.usa AND r.revisa IS NOT DISTINCT FROM v.revisa)
         OR (r.usa IS NOT DISTINCT FROM v.usa_nueva AND r.revisa IS NOT DISTINCT FROM v.revisa_nueva) THEN
        IF v_nombre IS NOT NULL THEN
          RAISE EXCEPTION 'reglas: hay dos iguales en % (%). No se cambia nada.', v.tabla, v.orden;
        END IF;
        v_nombre := r.polname;
      END IF;
    END LOOP;
    IF v_nombre IS NULL THEN
      RAISE EXCEPTION 'reglas: la de % (%, %) no es la revisada. No se cambia nada.', v.tabla, coalesce(v.regla, 'sin nombre'), v.orden;
    END IF;
    EXECUTE format('ALTER POLICY %I ON %s', v_nombre, v.tabla::regclass)
         || coalesce(' USING ' || v.usa, '')
         || coalesce(' WITH CHECK ' || v.revisa, '');
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policy p
                    WHERE p.polrelid = v.tabla::regclass AND p.polname = v_nombre
                      AND regexp_replace(pg_catalog.pg_get_expr(p.polqual, p.polrelid), '\s+', ' ', 'g') IS NOT DISTINCT FROM v.usa
                      AND regexp_replace(pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid), '\s+', ' ', 'g') IS NOT DISTINCT FROM v.revisa) THEN
      RAISE EXCEPTION 'reglas: % de % no quedo como se esperaba', v_nombre, v.tabla;
    END IF;
  END LOOP;
  PERFORM set_config('search_path', v_ruta, true);
END
$reglas$;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231002600';

COMMIT;
