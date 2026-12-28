-- Una sola regla de acceso por acción y por rol en trece tablas. Nadie ve ni puede hacer nada distinto.
--
-- Con dos reglas que dejan pasar para la misma acción, la base revisa las dos en cada fila. Las que se repetían se juntan en una
-- que dice «esto o aquello», que es lo que ya valían juntas. Una regla «para todo» repetía también la lectura: queda en sus tres
-- escrituras. Donde una parte era para cualquiera y otra solo con sesión, quedan dos, una por rol.
--
-- ORDEN CON LA WEB: da igual. La web no nombra reglas.
--
-- FRENO. Las reglas de cada tabla tienen que ser las revisadas, letra por letra, o ya las de aquí. Si alguna es otra, dice en qué
-- tabla y no se cambia nada. Cuenta con 20261231002600 y 20261231004200. Todo va en una transacción: nadie llega a ver una tabla sin sus reglas.
--
-- Sin BEGIN/COMMIT: la transacción la pone quien la aplica. Se puede repetir.
-- Reversión: docs/rollback/20261231005600_reglas_de_acceso_sin_repetir_rollback.sql
-- Prueba: scripts/test-reglas-de-acceso-sin-repetir-sql.ts

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v         RECORD;
  v_huella  TEXT;
  v_otras   TEXT := '';
  v_ruta    TEXT := current_setting('search_path');
BEGIN
  -- pg_get_expr escribe los nombres según la ruta.
  PERFORM set_config('search_path', 'public, pg_temp', true);
  FOR v IN SELECT * FROM (VALUES
      ('categories', '31c7cc0d3fa1f2ca410c2693e3061ad8', 'd4e22e8a0ec025376b2c365707e21009',
       ARRAY['Anyone can view active categories', 'Admin can manage categories', 'Signed in users view categories', 'Admin can insert categories', 'Admin can update categories', 'Admin can delete categories']),
      ('coupons', '050564ed6dc5aeee9965924b1acf5665', '908e9a845f8ea9ea0f7a2b57a3c15812',
       ARRAY['Anyone can view active coupons', 'Sellers can manage own coupons', 'Signed in users view coupons', 'Sellers can insert own coupons', 'Sellers can update own coupons', 'Sellers can delete own coupons']),
      ('disputes', '381ba2bd3829cbba176288963922d3e9', '46c4f556bdfc4f70dc55de76606703ea',
       ARRAY['Participants can view own disputes', 'disputes_admin_lectura', 'Participants and admin view disputes']),
      ('product_variants', '02e6a9b3eb38078dea0c49e5cd4d9b02', '1976f42fbf7cad976ee424d9cf81a5f0',
       ARRAY['Variants follow their listing', 'Sellers can manage own variants', 'Sellers can insert own variants', 'Sellers can update own variants', 'Sellers can delete own variants']),
      ('service_availability', '75b045dd89b7b5ec6d3f8155a4639079', 'b22fbe729b9b2d5dee2898049da7294f',
       ARRAY['Availability follows its listing', 'Sellers can manage own availability', 'Sellers can insert own availability', 'Sellers can update own availability', 'Sellers can delete own availability']),
      ('purchase_request_categories', 'f884b5ad5e29b156c2d0217531d796a2', '8da2619e65abbb5480c4320d0700760e',
       ARRAY['prc_select', 'prc_select_oferte', 'prc_select_con_sesion']),
      ('purchase_requests', '66de52174a6b7d3d244e2a5d700d6459', '2164d8a0165ac618797bb936b0313f3f',
       ARRAY['purchase_requests_select', 'purchase_requests_select_oferte', 'purchase_requests_select_con_sesion']),
      ('reports', '68ff9b8135351537fd6a9c1f72fee9bc', '00eef40b228f40c7c6f1f16dc67b8a19',
       ARRAY['users_see_own_reports', 'admins_see_all_reports', 'own_reports_or_team']),
      ('sale_confirmations', '98c288874b7680ae9e0bf1836c16665d', 'f6796eccf65e119b417ef0a748258f91',
       ARRAY['Participants can view own confirmations', 'Admin can view all confirmations', 'Participants and admin view confirmations']),
      ('seller_verification', '0b8afe1cbc50d9e921cb7529c4a57b03', '484444ea0a66b340ecf570d28b7b3078',
       ARRAY['Users can view own verification', 'Users can submit verification', 'Users can update own verification', 'Admin can manage verifications', 'Users view own verification, admin all', 'Admin can delete verifications']),
      ('trust_level_verification', 'b89474fb046882fc9bc4ab0102f9e2e6', 'a9e727b3cee9f01c950cffeec945a9fa',
       ARRAY['Users can view own trust verification', 'Users can submit trust verification', 'Users can create own verification', 'Users can update own trust verification', 'Admin can manage trust verifications', 'Users view own trust verification, admin all', 'Users submit own trust verification, admin any', 'Users update own trust verification, admin any', 'Admin can delete trust verifications']),
      ('user_roles', 'e3af885e791070c13284465a0883ca59', '8931b875fdecef0e2954d2f808c01e9f',
       ARRAY['Users can view own roles', 'Admin can manage roles', 'Users view own roles, admin all', 'Admin can insert roles', 'Admin can update roles', 'Admin can delete roles']),
      ('verification_consent', '8f957f37e9aac6a59fca78f4be2133d5', '0bc2f5a9a3f36a99f13be1828b0c11f6',
       ARRAY['Usuario ve su propio consentimiento', 'Admin gestiona consentimientos', 'Consentimientos propios, y todos para admin', 'Admin agrega consentimientos', 'Admin cambia consentimientos', 'Admin borra consentimientos'])
    ) t(tabla, antes, despues, reglas)
  LOOP
    SELECT md5(string_agg(x.regla, E'\n' ORDER BY x.regla COLLATE "C")) INTO v_huella
      FROM (SELECT concat_ws(' | ', p.polname, p.polcmd, p.polpermissive,
                     (SELECT string_agg(CASE WHEN r = 0 THEN 'public' ELSE pg_get_userbyid(r)::text END, ',' ORDER BY r) FROM unnest(p.polroles) r),
                     coalesce(regexp_replace(pg_get_expr(p.polqual, p.polrelid), '\s+', ' ', 'g'), '-'),
                     coalesce(regexp_replace(pg_get_expr(p.polwithcheck, p.polrelid), '\s+', ' ', 'g'), '-')) AS regla
              FROM pg_catalog.pg_policy p
             WHERE p.polrelid = ('public.' || v.tabla)::regclass AND p.polname::text = ANY (v.reglas)) x;
    -- La tercera es user_roles como está en la base: su regla de admin repite la condición en WITH CHECK, que vale lo mismo.
    IF v_huella IS NULL OR v_huella NOT IN (v.antes, v.despues, '2299835cfdb125d75d7725fd9e7f9e4d') THEN
      v_otras := v_otras || format(' %s (%s)', v.tabla, coalesce(v_huella, 'sin reglas'));
    END IF;
  END LOOP;
  PERFORM set_config('search_path', v_ruta, true);
  IF v_otras <> '' THEN
    RAISE EXCEPTION 'reglas: no son las revisadas en%. No se cambia nada.', v_otras;
  END IF;
END
$freno$;

-- Todos leen las activas; el admin, todas, y solo el admin escribe.
DROP POLICY IF EXISTS "Anyone can view active categories" ON public.categories;
DROP POLICY IF EXISTS "Admin can manage categories" ON public.categories;
DROP POLICY IF EXISTS "Signed in users view categories" ON public.categories;
DROP POLICY IF EXISTS "Admin can insert categories" ON public.categories;
DROP POLICY IF EXISTS "Admin can update categories" ON public.categories;
DROP POLICY IF EXISTS "Admin can delete categories" ON public.categories;
CREATE POLICY "Anyone can view active categories" ON public.categories
  FOR SELECT TO anon
  USING (activo = true);
CREATE POLICY "Signed in users view categories" ON public.categories
  FOR SELECT TO authenticated
  USING (activo = true OR public.has_role((SELECT auth.uid()), 'admin'::public.app_role));
CREATE POLICY "Admin can insert categories" ON public.categories
  FOR INSERT TO authenticated
  WITH CHECK (public.has_role((SELECT auth.uid()), 'admin'::public.app_role));
CREATE POLICY "Admin can update categories" ON public.categories
  FOR UPDATE TO authenticated
  USING (public.has_role((SELECT auth.uid()), 'admin'::public.app_role));
CREATE POLICY "Admin can delete categories" ON public.categories
  FOR DELETE TO authenticated
  USING (public.has_role((SELECT auth.uid()), 'admin'::public.app_role));

-- Todos leen los activos; quien vende, también los suyos apagados, y solo escribe los suyos.
DROP POLICY IF EXISTS "Anyone can view active coupons" ON public.coupons;
DROP POLICY IF EXISTS "Sellers can manage own coupons" ON public.coupons;
DROP POLICY IF EXISTS "Signed in users view coupons" ON public.coupons;
DROP POLICY IF EXISTS "Sellers can insert own coupons" ON public.coupons;
DROP POLICY IF EXISTS "Sellers can update own coupons" ON public.coupons;
DROP POLICY IF EXISTS "Sellers can delete own coupons" ON public.coupons;
CREATE POLICY "Anyone can view active coupons" ON public.coupons
  FOR SELECT TO anon
  USING (activo = true);
CREATE POLICY "Signed in users view coupons" ON public.coupons
  FOR SELECT TO authenticated
  USING (activo = true OR (SELECT auth.uid()) = vendedor_id);
CREATE POLICY "Sellers can insert own coupons" ON public.coupons
  FOR INSERT TO authenticated
  WITH CHECK ((SELECT auth.uid()) = vendedor_id);
CREATE POLICY "Sellers can update own coupons" ON public.coupons
  FOR UPDATE TO authenticated
  USING ((SELECT auth.uid()) = vendedor_id);
CREATE POLICY "Sellers can delete own coupons" ON public.coupons
  FOR DELETE TO authenticated
  USING ((SELECT auth.uid()) = vendedor_id);

-- Las leen sus dos personas y el admin.
DROP POLICY IF EXISTS "Participants can view own disputes" ON public.disputes;
DROP POLICY IF EXISTS "disputes_admin_lectura" ON public.disputes;
DROP POLICY IF EXISTS "Participants and admin view disputes" ON public.disputes;
CREATE POLICY "Participants and admin view disputes" ON public.disputes
  FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = reporter_id OR (SELECT auth.uid()) = reported_id OR EXISTS (SELECT 1 FROM public.user_roles WHERE user_roles.user_id = (SELECT auth.uid()) AND user_roles.role = 'admin'::public.app_role));

-- Leer ya lo decía la de su publicación, también para la dueña. La de todo queda en sus tres escrituras.
DROP POLICY IF EXISTS "Variants follow their listing" ON public.product_variants;
DROP POLICY IF EXISTS "Sellers can manage own variants" ON public.product_variants;
DROP POLICY IF EXISTS "Sellers can insert own variants" ON public.product_variants;
DROP POLICY IF EXISTS "Sellers can update own variants" ON public.product_variants;
DROP POLICY IF EXISTS "Sellers can delete own variants" ON public.product_variants;
CREATE POLICY "Variants follow their listing" ON public.product_variants
  FOR SELECT TO public
  USING (EXISTS (SELECT 1 FROM public.products_services p WHERE p.id = product_variants.producto_id
      AND ((p.is_hidden = false AND p.estatus = 'disponible'::public.listing_status) OR p.creador_id = (SELECT auth.uid()))));
CREATE POLICY "Sellers can insert own variants" ON public.product_variants
  FOR INSERT TO authenticated
  WITH CHECK (EXISTS (SELECT 1 FROM public.products_services WHERE products_services.id = product_variants.producto_id AND products_services.creador_id = (SELECT auth.uid())));
CREATE POLICY "Sellers can update own variants" ON public.product_variants
  FOR UPDATE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.products_services WHERE products_services.id = product_variants.producto_id AND products_services.creador_id = (SELECT auth.uid())));
CREATE POLICY "Sellers can delete own variants" ON public.product_variants
  FOR DELETE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.products_services WHERE products_services.id = product_variants.producto_id AND products_services.creador_id = (SELECT auth.uid())));

-- Igual que las variantes.
DROP POLICY IF EXISTS "Availability follows its listing" ON public.service_availability;
DROP POLICY IF EXISTS "Sellers can manage own availability" ON public.service_availability;
DROP POLICY IF EXISTS "Sellers can insert own availability" ON public.service_availability;
DROP POLICY IF EXISTS "Sellers can update own availability" ON public.service_availability;
DROP POLICY IF EXISTS "Sellers can delete own availability" ON public.service_availability;
CREATE POLICY "Availability follows its listing" ON public.service_availability
  FOR SELECT TO public
  USING (EXISTS (SELECT 1 FROM public.products_services p WHERE p.id = service_availability.servicio_id
      AND ((p.is_hidden = false AND p.estatus = 'disponible'::public.listing_status) OR p.creador_id = (SELECT auth.uid()))));
CREATE POLICY "Sellers can insert own availability" ON public.service_availability
  FOR INSERT TO authenticated
  WITH CHECK (EXISTS (SELECT 1 FROM public.products_services WHERE products_services.id = service_availability.servicio_id AND products_services.creador_id = (SELECT auth.uid())));
CREATE POLICY "Sellers can update own availability" ON public.service_availability
  FOR UPDATE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.products_services WHERE products_services.id = service_availability.servicio_id AND products_services.creador_id = (SELECT auth.uid())));
CREATE POLICY "Sellers can delete own availability" ON public.service_availability
  FOR DELETE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.products_services WHERE products_services.id = service_availability.servicio_id AND products_services.creador_id = (SELECT auth.uid())));

-- Las de una solicitud abierta o propia; con sesión, también las de aquellas en las que ofertó.
DROP POLICY IF EXISTS "prc_select" ON public.purchase_request_categories;
DROP POLICY IF EXISTS "prc_select_oferte" ON public.purchase_request_categories;
DROP POLICY IF EXISTS "prc_select_con_sesion" ON public.purchase_request_categories;
CREATE POLICY "prc_select" ON public.purchase_request_categories
  FOR SELECT TO anon
  USING (EXISTS (SELECT 1 FROM public.purchase_requests pr WHERE pr.id = purchase_request_categories.request_id
      AND (pr.status = 'open'::public.request_status OR pr.buyer_id = (SELECT auth.uid()))));
CREATE POLICY "prc_select_con_sesion" ON public.purchase_request_categories
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.purchase_requests pr WHERE pr.id = purchase_request_categories.request_id
      AND (pr.status = 'open'::public.request_status OR pr.buyer_id = (SELECT auth.uid())))
    OR (request_id = ANY ((SELECT vicino_guard.solicitudes_que_oferte())::uuid[])
      AND EXISTS (SELECT 1 FROM public.purchase_requests pr WHERE pr.id = purchase_request_categories.request_id)));

-- Las abiertas o propias; con sesión, también aquellas en las que ofertó.
DROP POLICY IF EXISTS "purchase_requests_select" ON public.purchase_requests;
DROP POLICY IF EXISTS "purchase_requests_select_oferte" ON public.purchase_requests;
DROP POLICY IF EXISTS "purchase_requests_select_con_sesion" ON public.purchase_requests;
CREATE POLICY "purchase_requests_select" ON public.purchase_requests
  FOR SELECT TO anon
  USING (buyer_id = (SELECT auth.uid()) OR (status = 'open'::public.request_status
      AND EXISTS (SELECT 1 FROM public.profiles pr WHERE pr.id = purchase_requests.buyer_id AND pr.is_hidden = false)));
CREATE POLICY "purchase_requests_select_con_sesion" ON public.purchase_requests
  FOR SELECT TO authenticated
  USING (buyer_id = (SELECT auth.uid()) OR (status = 'open'::public.request_status
      AND EXISTS (SELECT 1 FROM public.profiles pr WHERE pr.id = purchase_requests.buyer_id AND pr.is_hidden = false))
    OR (id = ANY ((SELECT vicino_guard.solicitudes_que_oferte())::uuid[])
      AND EXISTS (SELECT 1 FROM public.profiles pr WHERE pr.id = purchase_requests.buyer_id AND pr.is_hidden = false)));

-- Cada quien lee los suyos; el equipo, todos.
DROP POLICY IF EXISTS "users_see_own_reports" ON public.reports;
DROP POLICY IF EXISTS "admins_see_all_reports" ON public.reports;
DROP POLICY IF EXISTS "own_reports_or_team" ON public.reports;
CREATE POLICY "own_reports_or_team" ON public.reports
  FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = reporter_id OR public.has_role((SELECT auth.uid()), 'admin'::public.app_role) OR public.has_role((SELECT auth.uid()), 'moderator'::public.app_role));

-- Las leen sus dos personas y el admin.
DROP POLICY IF EXISTS "Participants can view own confirmations" ON public.sale_confirmations;
DROP POLICY IF EXISTS "Admin can view all confirmations" ON public.sale_confirmations;
DROP POLICY IF EXISTS "Participants and admin view confirmations" ON public.sale_confirmations;
CREATE POLICY "Participants and admin view confirmations" ON public.sale_confirmations
  FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = buyer_id OR (SELECT auth.uid()) = seller_id OR EXISTS (SELECT 1 FROM public.user_roles WHERE user_roles.user_id = (SELECT auth.uid()) AND user_roles.role = 'admin'::public.app_role));

-- Cada quien la suya, y siempre pendiente; el admin lee todas. Escribir en una ajena sigue contestando 42501.
DROP POLICY IF EXISTS "Users can view own verification" ON public.seller_verification;
DROP POLICY IF EXISTS "Users can submit verification" ON public.seller_verification;
DROP POLICY IF EXISTS "Users can update own verification" ON public.seller_verification;
DROP POLICY IF EXISTS "Admin can manage verifications" ON public.seller_verification;
DROP POLICY IF EXISTS "Users view own verification, admin all" ON public.seller_verification;
DROP POLICY IF EXISTS "Admin can delete verifications" ON public.seller_verification;
CREATE POLICY "Users view own verification, admin all" ON public.seller_verification
  FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id OR EXISTS (SELECT 1 FROM public.user_roles WHERE user_roles.user_id = (SELECT auth.uid()) AND user_roles.role = 'admin'::public.app_role));
CREATE POLICY "Users can submit verification" ON public.seller_verification
  FOR INSERT TO authenticated
  WITH CHECK ((SELECT auth.uid()) = user_id AND (status IS NULL OR status = 'pending'::public.verification_status));
CREATE POLICY "Users can update own verification" ON public.seller_verification
  FOR UPDATE TO authenticated
  USING ((SELECT auth.uid()) = user_id OR EXISTS (SELECT 1 FROM public.user_roles WHERE user_roles.user_id = (SELECT auth.uid()) AND user_roles.role = 'admin'::public.app_role))
  WITH CHECK ((SELECT auth.uid()) = user_id AND (status IS NULL OR status = 'pending'::public.verification_status));
CREATE POLICY "Admin can delete verifications" ON public.seller_verification
  FOR DELETE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.user_roles WHERE user_roles.user_id = (SELECT auth.uid()) AND user_roles.role = 'admin'::public.app_role));

-- Dos de sus tres reglas para agregar decían lo mismo.
DROP POLICY IF EXISTS "Users can view own trust verification" ON public.trust_level_verification;
DROP POLICY IF EXISTS "Users can submit trust verification" ON public.trust_level_verification;
DROP POLICY IF EXISTS "Users can create own verification" ON public.trust_level_verification;
DROP POLICY IF EXISTS "Users can update own trust verification" ON public.trust_level_verification;
DROP POLICY IF EXISTS "Admin can manage trust verifications" ON public.trust_level_verification;
DROP POLICY IF EXISTS "Users view own trust verification, admin all" ON public.trust_level_verification;
DROP POLICY IF EXISTS "Users submit own trust verification, admin any" ON public.trust_level_verification;
DROP POLICY IF EXISTS "Users update own trust verification, admin any" ON public.trust_level_verification;
DROP POLICY IF EXISTS "Admin can delete trust verifications" ON public.trust_level_verification;
CREATE POLICY "Users view own trust verification, admin all" ON public.trust_level_verification
  FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id OR EXISTS (SELECT 1 FROM public.user_roles WHERE user_roles.user_id = (SELECT auth.uid()) AND user_roles.role = 'admin'::public.app_role));
CREATE POLICY "Users submit own trust verification, admin any" ON public.trust_level_verification
  FOR INSERT TO authenticated
  WITH CHECK ((SELECT auth.uid()) = user_id OR EXISTS (SELECT 1 FROM public.user_roles WHERE user_roles.user_id = (SELECT auth.uid()) AND user_roles.role = 'admin'::public.app_role));
CREATE POLICY "Users update own trust verification, admin any" ON public.trust_level_verification
  FOR UPDATE TO authenticated
  USING ((SELECT auth.uid()) = user_id OR EXISTS (SELECT 1 FROM public.user_roles WHERE user_roles.user_id = (SELECT auth.uid()) AND user_roles.role = 'admin'::public.app_role));
CREATE POLICY "Admin can delete trust verifications" ON public.trust_level_verification
  FOR DELETE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.user_roles WHERE user_roles.user_id = (SELECT auth.uid()) AND user_roles.role = 'admin'::public.app_role));

-- Cada quien lee los suyos; el admin lee y escribe todos.
DROP POLICY IF EXISTS "Users can view own roles" ON public.user_roles;
DROP POLICY IF EXISTS "Admin can manage roles" ON public.user_roles;
DROP POLICY IF EXISTS "Users view own roles, admin all" ON public.user_roles;
DROP POLICY IF EXISTS "Admin can insert roles" ON public.user_roles;
DROP POLICY IF EXISTS "Admin can update roles" ON public.user_roles;
DROP POLICY IF EXISTS "Admin can delete roles" ON public.user_roles;
CREATE POLICY "Users view own roles, admin all" ON public.user_roles
  FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id OR public.has_role((SELECT auth.uid()), 'admin'::public.app_role));
CREATE POLICY "Admin can insert roles" ON public.user_roles
  FOR INSERT TO authenticated
  WITH CHECK (public.has_role((SELECT auth.uid()), 'admin'::public.app_role));
CREATE POLICY "Admin can update roles" ON public.user_roles
  FOR UPDATE TO authenticated
  USING (public.has_role((SELECT auth.uid()), 'admin'::public.app_role));
CREATE POLICY "Admin can delete roles" ON public.user_roles
  FOR DELETE TO authenticated
  USING (public.has_role((SELECT auth.uid()), 'admin'::public.app_role));

-- Cada quien lee los suyos; el admin lee y escribe todos.
DROP POLICY IF EXISTS "Usuario ve su propio consentimiento" ON public.verification_consent;
DROP POLICY IF EXISTS "Admin gestiona consentimientos" ON public.verification_consent;
DROP POLICY IF EXISTS "Consentimientos propios, y todos para admin" ON public.verification_consent;
DROP POLICY IF EXISTS "Admin agrega consentimientos" ON public.verification_consent;
DROP POLICY IF EXISTS "Admin cambia consentimientos" ON public.verification_consent;
DROP POLICY IF EXISTS "Admin borra consentimientos" ON public.verification_consent;
CREATE POLICY "Consentimientos propios, y todos para admin" ON public.verification_consent
  FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id OR EXISTS (SELECT 1 FROM public.user_roles WHERE user_roles.user_id = (SELECT auth.uid()) AND user_roles.role = 'admin'::public.app_role));
CREATE POLICY "Admin agrega consentimientos" ON public.verification_consent
  FOR INSERT TO authenticated
  WITH CHECK (EXISTS (SELECT 1 FROM public.user_roles WHERE user_roles.user_id = (SELECT auth.uid()) AND user_roles.role = 'admin'::public.app_role));
CREATE POLICY "Admin cambia consentimientos" ON public.verification_consent
  FOR UPDATE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.user_roles WHERE user_roles.user_id = (SELECT auth.uid()) AND user_roles.role = 'admin'::public.app_role));
CREATE POLICY "Admin borra consentimientos" ON public.verification_consent
  FOR DELETE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.user_roles WHERE user_roles.user_id = (SELECT auth.uid()) AND user_roles.role = 'admin'::public.app_role));

-- Lo que tiene que quedar. Si algo no cuadra, no se aplica nada.
DO $verify$
DECLARE
  v         RECORD;
  v_huella  TEXT;
  v_otras   TEXT := '';
  v_ruta    TEXT := current_setting('search_path');
BEGIN
  -- pg_get_expr escribe los nombres según la ruta.
  PERFORM set_config('search_path', 'public, pg_temp', true);
  FOR v IN SELECT * FROM (VALUES
      ('categories', '31c7cc0d3fa1f2ca410c2693e3061ad8', 'd4e22e8a0ec025376b2c365707e21009',
       ARRAY['Anyone can view active categories', 'Admin can manage categories', 'Signed in users view categories', 'Admin can insert categories', 'Admin can update categories', 'Admin can delete categories']),
      ('coupons', '050564ed6dc5aeee9965924b1acf5665', '908e9a845f8ea9ea0f7a2b57a3c15812',
       ARRAY['Anyone can view active coupons', 'Sellers can manage own coupons', 'Signed in users view coupons', 'Sellers can insert own coupons', 'Sellers can update own coupons', 'Sellers can delete own coupons']),
      ('disputes', '381ba2bd3829cbba176288963922d3e9', '46c4f556bdfc4f70dc55de76606703ea',
       ARRAY['Participants can view own disputes', 'disputes_admin_lectura', 'Participants and admin view disputes']),
      ('product_variants', '02e6a9b3eb38078dea0c49e5cd4d9b02', '1976f42fbf7cad976ee424d9cf81a5f0',
       ARRAY['Variants follow their listing', 'Sellers can manage own variants', 'Sellers can insert own variants', 'Sellers can update own variants', 'Sellers can delete own variants']),
      ('service_availability', '75b045dd89b7b5ec6d3f8155a4639079', 'b22fbe729b9b2d5dee2898049da7294f',
       ARRAY['Availability follows its listing', 'Sellers can manage own availability', 'Sellers can insert own availability', 'Sellers can update own availability', 'Sellers can delete own availability']),
      ('purchase_request_categories', 'f884b5ad5e29b156c2d0217531d796a2', '8da2619e65abbb5480c4320d0700760e',
       ARRAY['prc_select', 'prc_select_oferte', 'prc_select_con_sesion']),
      ('purchase_requests', '66de52174a6b7d3d244e2a5d700d6459', '2164d8a0165ac618797bb936b0313f3f',
       ARRAY['purchase_requests_select', 'purchase_requests_select_oferte', 'purchase_requests_select_con_sesion']),
      ('reports', '68ff9b8135351537fd6a9c1f72fee9bc', '00eef40b228f40c7c6f1f16dc67b8a19',
       ARRAY['users_see_own_reports', 'admins_see_all_reports', 'own_reports_or_team']),
      ('sale_confirmations', '98c288874b7680ae9e0bf1836c16665d', 'f6796eccf65e119b417ef0a748258f91',
       ARRAY['Participants can view own confirmations', 'Admin can view all confirmations', 'Participants and admin view confirmations']),
      ('seller_verification', '0b8afe1cbc50d9e921cb7529c4a57b03', '484444ea0a66b340ecf570d28b7b3078',
       ARRAY['Users can view own verification', 'Users can submit verification', 'Users can update own verification', 'Admin can manage verifications', 'Users view own verification, admin all', 'Admin can delete verifications']),
      ('trust_level_verification', 'b89474fb046882fc9bc4ab0102f9e2e6', 'a9e727b3cee9f01c950cffeec945a9fa',
       ARRAY['Users can view own trust verification', 'Users can submit trust verification', 'Users can create own verification', 'Users can update own trust verification', 'Admin can manage trust verifications', 'Users view own trust verification, admin all', 'Users submit own trust verification, admin any', 'Users update own trust verification, admin any', 'Admin can delete trust verifications']),
      ('user_roles', 'e3af885e791070c13284465a0883ca59', '8931b875fdecef0e2954d2f808c01e9f',
       ARRAY['Users can view own roles', 'Admin can manage roles', 'Users view own roles, admin all', 'Admin can insert roles', 'Admin can update roles', 'Admin can delete roles']),
      ('verification_consent', '8f957f37e9aac6a59fca78f4be2133d5', '0bc2f5a9a3f36a99f13be1828b0c11f6',
       ARRAY['Usuario ve su propio consentimiento', 'Admin gestiona consentimientos', 'Consentimientos propios, y todos para admin', 'Admin agrega consentimientos', 'Admin cambia consentimientos', 'Admin borra consentimientos'])
    ) t(tabla, antes, despues, reglas)
  LOOP
    SELECT md5(string_agg(x.regla, E'\n' ORDER BY x.regla COLLATE "C")) INTO v_huella
      FROM (SELECT concat_ws(' | ', p.polname, p.polcmd, p.polpermissive,
                     (SELECT string_agg(CASE WHEN r = 0 THEN 'public' ELSE pg_get_userbyid(r)::text END, ',' ORDER BY r) FROM unnest(p.polroles) r),
                     coalesce(regexp_replace(pg_get_expr(p.polqual, p.polrelid), '\s+', ' ', 'g'), '-'),
                     coalesce(regexp_replace(pg_get_expr(p.polwithcheck, p.polrelid), '\s+', ' ', 'g'), '-')) AS regla
              FROM pg_catalog.pg_policy p
             WHERE p.polrelid = ('public.' || v.tabla)::regclass AND p.polname::text = ANY (v.reglas)) x;
    IF v_huella IS DISTINCT FROM v.despues THEN
      v_otras := v_otras || format(' %s (%s)', v.tabla, coalesce(v_huella, 'sin reglas'));
    END IF;
  END LOOP;
  PERFORM set_config('search_path', v_ruta, true);
  IF v_otras <> '' THEN
    RAISE EXCEPTION 'reglas: no quedaron como se esperaba en%', v_otras;
  END IF;
END
$verify$;
