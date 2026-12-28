-- Funciones y reglas como las pide el revisor de Supabase. Nadie ve ni puede hacer nada distinto.
--
-- 1. Doce funciones quedan con su ruta de busqueda fija. Es la vacia cuando su cuerpo nombra el esquema de cada tabla o no lee
--    ninguna; check_max_3_categories() y expire_stale_confirmations() nombran las suyas a secas y llevan public, pg_temp.
-- 2. Las funciones que solo corre su disparador dejan de poder pedirse por su nombre. Un disparador no necesita ese permiso: lo
--    mira la base al crearlo, no cada vez que corre.
-- 3. Once reglas de acceso preguntan quien es la persona una vez por consulta, y no una vez por fila: auth.uid() pasa a
--    (SELECT auth.uid()). Dicen lo mismo. purchase_requests_update no esta en la lista: ya la dejo asi 20261231002100.
--
-- ORDEN CON LA WEB: da igual.
--
-- FRENO. El cuerpo de las doce funciones y la expresion de las once reglas tienen que ser los revisados. Las reglas se comparan
-- como las escribe pg_get_expr, sin contar saltos de renglon. Las que no traen nombre en la lista se buscan por su tabla, su orden
-- y su expresion.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261231002600_ruta_y_permisos_de_disparadores_y_reglas_rollback.sql.
-- Prueba: scripts/test-ruta-permisos-y-reglas-sql.ts.

SET LOCAL lock_timeout = '5s';

DO $rutas$
DECLARE
  v     record;
  v_oid oid;
  v_md5 text;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('apple_registros_tope',                    '5c5bca2fd23c558e27261a96eac3b877', ''''''),
      ('auto_confirm_initiator',                  '3dc7e6ca7d50ba60e28e2e1a605a2875', ''''''),
      ('block_audit_log_mutation',                '205090d6c67d291aee2d59a20198890c', ''''''),
      ('block_critical_reports_%',                '4a9342f5a1b5f6e15b6cb7c55ac8fa31', ''''''),
      ('check_max_3_categories',                  'e25bbb74d08f07988d83bc5261f72aa5', 'public, pg_temp'),
      ('expire_stale_confirmations',              '4e83d3e926500fffdd4df989fc0c59d4', 'public, pg_temp'),
      ('generate_product_slug',                   'dec4de321492e27daa1c417b8116d94f', ''''''),
      ('handle_updated_at',                       'da5ac28a58c8b4bb30209bf0d3d7082c', ''''''),
      ('loyalty_nombre_corto',                    '7e5e45eb63f971d7d31add1ade665222', ''''''),
      ('loyalty_versiones_inmutables',            'b433a12c763ec7447122ae47bec5791b', ''''''),
      ('prevent_frozen_update',                   'e79228c5dde671767e64cabd393657ab', ''''''),
      -- Dos: el del repo, y el mismo sin sus dos comentarios, como se aplico en produccion.
      ('protect_critical_reports_audit_trail',    '5e0df1f282f792550d5b881dfd24a302 d9c2c81a33b9f6468a14c44ee5d47f04', '''''')
    ) t(funcion, cuerpo, ruta)
  LOOP
    -- STRICT: una, ni ninguna ni dos.
    SELECT p.oid, md5(replace(p.prosrc, chr(13), '')) INTO STRICT v_oid, v_md5
      FROM pg_catalog.pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE v.funcion;
    IF v_md5 <> ALL (string_to_array(v.cuerpo, ' ')) THEN
      RAISE EXCEPTION 'rutas: el cuerpo vivo de % no es el revisado (md5 %). No se cambia nada.', v_oid::regprocedure, v_md5;
    END IF;
    EXECUTE format('ALTER FUNCTION %s SET search_path = %s', v_oid::regprocedure, v.ruta);
  END LOOP;
END
$rutas$;

DO $permisos$
DECLARE
  v_funcion text;
  v_oid     oid;
BEGIN
  FOREACH v_funcion IN ARRAY ARRAY[
    'appointments_guard_update', 'auto_confirm_initiator', 'auto_hide_on_threshold', 'avanzar_producto_revision_chat',
    'block_audit_log_mutation', 'block_critical_reports_%', 'call_send_push_on_appointment', 'call_send_push_on_booking',
    'call_send_push_on_message', 'call_send_push_on_sale', 'check_max_3_categories', 'check_sale_completion',
    'contadores_nacen_en_cero', 'enforce_max_request_categories', 'exigir_cobertura_operacion', 'generate_product_slug',
    'generate_user_id', 'guard_sale_confirmation_client_update', 'guard_verification_approval',
    'handle_child_safety_report', 'handle_new_user', 'handle_sale_cancellation', 'handle_updated_at',
    'notify_appointment_created', 'notify_new_review', 'notify_report_created', 'notify_sale_completed',
    'notify_sale_confirmation_created', 'prevent_frozen_update', 'protect_critical_reports_audit_trail',
    'require_store_name', 'sincronizar_insignia_de_verificacion', 'sync_reviews_visibility', 'update_profile_trust_level',
    'update_trust_level_from_points'
  ] LOOP
    SELECT p.oid INTO STRICT v_oid
      FROM pg_catalog.pg_proc p
     WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE v_funcion AND p.prorettype = 'pg_catalog.trigger'::regtype;
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', v_oid::regprocedure);
    IF has_function_privilege('anon', v_oid, 'EXECUTE') OR has_function_privilege('authenticated', v_oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'permisos: % no quedo como se esperaba', v_oid::regprocedure;
    END IF;
  END LOOP;
END
$permisos$;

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
         || coalesce(' USING ' || replace(v.usa, 'auth.uid()', '(SELECT auth.uid())'), '')
         || coalesce(' WITH CHECK ' || replace(v.revisa, 'auth.uid()', '(SELECT auth.uid())'), '');
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policy p
                    WHERE p.polrelid = v.tabla::regclass AND p.polname = v_nombre
                      AND regexp_replace(pg_catalog.pg_get_expr(p.polqual, p.polrelid), '\s+', ' ', 'g') IS NOT DISTINCT FROM v.usa_nueva
                      AND regexp_replace(pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid), '\s+', ' ', 'g') IS NOT DISTINCT FROM v.revisa_nueva) THEN
      RAISE EXCEPTION 'reglas: % de % no quedo como se esperaba', v_nombre, v.tabla;
    END IF;
  END LOOP;
  PERFORM set_config('search_path', v_ruta, true);
END
$reglas$;
