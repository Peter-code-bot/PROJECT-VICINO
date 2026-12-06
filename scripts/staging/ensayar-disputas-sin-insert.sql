-- Ensayo en STAGING de 20261206004100_el_cliente_no_escribe_disputas.sql
-- (hallazgo C7). STAGING ONLY: nunca contra produccion.
--
-- Una sola transaccion que termina en ROLLBACK: no deja nada escrito, ni la
-- migracion ni los datos de prueba. Corre como postgres (SQL Editor del
-- staging o la Management API). Cada prueba revienta con un mensaje claro si
-- no da lo esperado: si la consulta termina sin error, paso todo.
--
--   A. Hoy: un tercero inserta una disputa ya «resuelta» sobre una venta
--      ajena. Si esto falla, el staging no reproduce el hueco.
--   B. El cuerpo exacto de la migracion. scripts/test-disputas-sin-insert.ts
--      comprueba que sea identico al del archivo.
--   C. Despues: ni el tercero, ni un participante, ni anon, ni el admin
--      escriben directo (42501 por privilegio); participantes y admin siguen
--      leyendo; el admin resuelve con resolve_dispute_admin y queda en
--      audit_log; y aunque alguien devolviera el GRANT, la RLS tampoco deja
--      insertar.
--
-- Datos: la venta mas reciente del staging con comprador y vendedor distintos
-- y dos perfiles ajenos a ella que no sean admin. Si el staging no los tiene
-- (el 6-dic-2026 tenia 2 perfiles y ninguna venta), se crean aqui dentro:
-- cuatro usuarios, un producto y una venta sinteticos. El rol admin de uno de
-- los ajenos tambien se concede aqui dentro. El ROLLBACK lo deshace todo.
BEGIN;

-- Datos sinteticos, solo si hacen falta --------------------------------------
-- Los triggers que se disparan (alta del perfil, producto, venta, metricas y
-- avisos) solo escriben en tablas de la base: ninguno usa dblink, http ni
-- pg_net (comprobado en el staging el 6-dic-2026). Por eso el ROLLBACK no deja
-- nada, tampoco fuera de la base.

DO $sinteticos$
DECLARE
  -- Empiezan por 00c7 para quedar primeros al ordenar los perfiles por id.
  v_ids constant uuid[] := ARRAY['00c70000-0000-4000-8000-000000000001',   -- comprador
                                 '00c70000-0000-4000-8000-000000000002',   -- vendedor
                                 '00c70000-0000-4000-8000-000000000003',   -- tercero
                                 '00c70000-0000-4000-8000-000000000004']::uuid[];  -- admin
  v_venta record;
  v_producto uuid;
  v_sintetica uuid;
BEGIN
  -- La misma venta que elegiria el escenario de abajo.
  SELECT sc.buyer_id, sc.seller_id INTO v_venta
    FROM public.sale_confirmations sc
   WHERE sc.buyer_id <> sc.seller_id
   ORDER BY sc.created_at DESC NULLS LAST
   LIMIT 1;
  IF FOUND THEN
    IF (SELECT count(*) FROM public.profiles pr
         WHERE pr.id NOT IN (v_venta.buyer_id, v_venta.seller_id)
           AND NOT EXISTS (SELECT 1 FROM public.user_roles ur
                            WHERE ur.user_id = pr.id AND ur.role = 'admin')) >= 2 THEN
      RETURN;
    END IF;
  END IF;

  -- El trigger on_auth_user_created crea cada perfil; el INSERT de despues
  -- cubre un staging sin ese trigger.
  INSERT INTO auth.users (instance_id, id, aud, role, email, encrypted_password,
                          raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  SELECT '00000000-0000-0000-0000-000000000000', u.id, 'authenticated', 'authenticated',
         format('ensayo-c7-%s@ensayo.invalid', u.n), '',
         '{"provider":"email","providers":["email"]}'::jsonb,
         jsonb_build_object('full_name', format('Ensayo C7 %s', u.n)), now(), now()
    FROM unnest(v_ids) WITH ORDINALITY AS u(id, n);
  INSERT INTO public.profiles (id, email)
  SELECT u.id, format('ensayo-c7-%s@ensayo.invalid', u.n)
    FROM unnest(v_ids) WITH ORDINALITY AS u(id, n)
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.products_services (creador_id, titulo, descripcion, categoria, precio)
  VALUES (v_ids[2], '[ENSAYO C7] producto sintetico', 'Lo deshace el ROLLBACK del ensayo.',
          'ensayo-c7', 1)
  RETURNING id INTO v_producto;

  INSERT INTO public.sale_confirmations (product_id, buyer_id, seller_id, initiated_by,
                                         precio_acordado)
  VALUES (v_producto, v_ids[1], v_ids[2], v_ids[1], 1)
  RETURNING id INTO v_sintetica;
  PERFORM set_config('c7.venta_sintetica', v_sintetica::text, true);
END
$sinteticos$;

-- Escenario ------------------------------------------------------------------

CREATE TEMP TABLE c7_escenario ON COMMIT DROP AS
SELECT sc.id AS venta, sc.buyer_id AS comprador, sc.seller_id AS vendedor,
       ajenos.ids[1] AS tercero, ajenos.ids[2] AS admin
  FROM public.sale_confirmations sc
  CROSS JOIN LATERAL (
    SELECT array_agg(p.id ORDER BY p.id) AS ids
      FROM (SELECT pr.id FROM public.profiles pr
             WHERE pr.id NOT IN (sc.buyer_id, sc.seller_id)
               -- Un admin de verdad como «tercero» veria la disputa y la
               -- podria resolver: el ensayo fallaria sin que hubiera hueco.
               AND NOT EXISTS (SELECT 1 FROM public.user_roles ur
                                WHERE ur.user_id = pr.id AND ur.role = 'admin')
             ORDER BY pr.id LIMIT 2) p
  ) ajenos
 WHERE sc.buyer_id <> sc.seller_id
 -- Primero la venta sintetica, si el bloque de arriba tuvo que crearla.
 ORDER BY sc.id = NULLIF(current_setting('c7.venta_sintetica', true), '')::uuid DESC NULLS LAST,
          sc.created_at DESC NULLS LAST
 LIMIT 1;

DO $escenario$
DECLARE e record;
BEGIN
  SELECT * INTO e FROM c7_escenario;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'PRECONDICION: el staging no tiene ninguna venta con comprador y vendedor distintos';
  END IF;
  IF e.tercero IS NULL OR e.admin IS NULL THEN
    RAISE EXCEPTION 'PRECONDICION: hacen falta dos perfiles ajenos a la venta';
  END IF;
  PERFORM set_config('c7.venta', e.venta::text, true),
          set_config('c7.comprador', e.comprador::text, true),
          set_config('c7.vendedor', e.vendedor::text, true),
          set_config('c7.tercero', e.tercero::text, true),
          set_config('c7.admin', e.admin::text, true);
END
$escenario$;

INSERT INTO public.user_roles (user_id, role)
VALUES (current_setting('c7.admin')::uuid, 'admin')
ON CONFLICT DO NOTHING;

-- Ejecuta p_sql con el rol y la sesion vigentes y exige el rechazo esperado.
CREATE FUNCTION pg_temp.c7_rechaza(p_que text, p_sql text, p_motivo text)
RETURNS void LANGUAGE plpgsql AS $fn$
BEGIN
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM LIKE p_motivo THEN
      RETURN;
    END IF;
    RAISE EXCEPTION '%: rechazado, pero por otra razon: %', p_que, SQLERRM;
  END;
  RAISE EXCEPTION '%: NO fue rechazado', p_que;
END
$fn$;
-- Por si el staging no le da EXECUTE a PUBLIC en las funciones nuevas.
GRANT EXECUTE ON FUNCTION pg_temp.c7_rechaza(text, text, text) TO anon, authenticated;

-- A. Hoy ---------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', current_setting('c7.tercero'), 'role', 'authenticated')::text, true);
DO $antes$
DECLARE v_filas integer;
BEGIN
  INSERT INTO public.disputes (sale_confirmation_id, reporter_id, reported_id, motivo,
                               status, resolucion, resolved_at)
  VALUES (current_setting('c7.venta')::uuid, current_setting('c7.tercero')::uuid,
          current_setting('c7.vendedor')::uuid, '[ENSAYO C7] tercero, ya resuelta',
          'resolved_buyer', 'la resolvio el propio cliente', now());
  GET DIAGNOSTICS v_filas = ROW_COUNT;
  IF v_filas <> 1 THEN
    RAISE EXCEPTION 'A: el tercero no inserto; el staging no reproduce el hueco';
  END IF;
EXCEPTION WHEN insufficient_privilege THEN
  RAISE EXCEPTION 'A: el staging ya rechaza al tercero (%). ¿Ya tiene la migracion?', SQLERRM;
END
$antes$;
RESET ROLE;

-- B. La migracion ------------------------------------------------------------

SET LOCAL lock_timeout = '5s';

-- 1. Sin INSERT desde el cliente.
DROP POLICY IF EXISTS "Users can create disputes" ON public.disputes;

-- 2. El admin lee por su politica; resolver es solo por RPC.
DROP POLICY IF EXISTS "Admin can manage disputes" ON public.disputes;
DROP POLICY IF EXISTS disputes_admin_lectura ON public.disputes;
CREATE POLICY disputes_admin_lectura ON public.disputes
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.user_roles
       WHERE user_id = (select auth.uid()) AND role = 'admin'
    )
  );

-- 3. Sin privilegios de escritura. La RLS ya no deja pasar nada, pero los
-- privilegios de tabla son la primera barrera y ninguna politica nueva los
-- reabre por accidente.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON public.disputes FROM PUBLIC, anon, authenticated;

-- 4. Comprobar que sirvio. Si algo no cuajo, revienta y se deshace todo.
DO $verify$
DECLARE
  v_rol text;
  v_priv text;
  v_escritura text;
  v_rpc_escribe boolean;
BEGIN
  FOREACH v_rol IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    -- has_any_column_privilege tambien ve los permisos por columna.
    FOREACH v_priv IN ARRAY ARRAY['INSERT', 'UPDATE', 'REFERENCES'] LOOP
      IF has_any_column_privilege(v_rol, 'public.disputes', v_priv) THEN
        RAISE EXCEPTION '% conserva % sobre disputes', v_rol, v_priv
          USING ERRCODE = '42501';
      END IF;
    END LOOP;
    FOREACH v_priv IN ARRAY ARRAY['DELETE', 'TRUNCATE', 'TRIGGER'] LOOP
      IF has_table_privilege(v_rol, 'public.disputes', v_priv) THEN
        RAISE EXCEPTION '% conserva % sobre disputes', v_rol, v_priv
          USING ERRCODE = '42501';
      END IF;
    END LOOP;
  END LOOP;

  -- Ninguna politica de escritura: ni las dos viejas ni otra con otro nombre.
  -- Si alguien devolviera el GRANT, la RLS tiene que seguir sin dejar pasar.
  SELECT string_agg(format('%s (%s)', policyname, cmd), ', ' ORDER BY policyname)
    INTO v_escritura
    FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'disputes' AND cmd <> 'SELECT';
  IF v_escritura IS NOT NULL THEN
    RAISE EXCEPTION 'quedan politicas de escritura en disputes: %', v_escritura;
  END IF;

  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.disputes'::regclass) THEN
    RAISE EXCEPTION 'disputes quedo sin RLS';
  END IF;

  -- Lo que no se debia tocar.
  IF NOT EXISTS (SELECT 1 FROM pg_policies
                  WHERE schemaname = 'public' AND tablename = 'disputes'
                    AND policyname = 'disputes_admin_lectura' AND cmd = 'SELECT') THEN
    RAISE EXCEPTION 'falta la lectura del admin: /admin/disputes se quedaria vacio';
  END IF;
  IF NOT has_table_privilege('authenticated', 'public.disputes', 'SELECT') THEN
    RAISE EXCEPTION 'se revoco de mas: authenticated perdio el SELECT de disputes';
  END IF;
  IF NOT has_function_privilege('authenticated',
       'public.resolve_dispute_admin(uuid, public.dispute_status, text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'authenticated perdio el EXECUTE de resolve_dispute_admin: el panel no podria resolver';
  END IF;

  -- El RPC escribe como su dueno. Con la politica del admin en solo lectura,
  -- ese dueno tiene que saltarse la RLS de disputes (dueno de la tabla sin
  -- FORCE, o BYPASSRLS). Si no, el UPDATE del RPC no veria ninguna fila y el
  -- panel contestaria «no encontrada o ya resuelta» a todo.
  SELECT p.prosecdef
         AND has_table_privilege(p.proowner, 'public.disputes', 'UPDATE')
         AND (r.rolsuper OR r.rolbypassrls
              OR (pg_has_role(p.proowner, c.relowner, 'USAGE') AND NOT c.relforcerowsecurity))
    INTO v_rpc_escribe
    FROM pg_proc p
    JOIN pg_roles r ON r.oid = p.proowner
    CROSS JOIN pg_class c
   WHERE p.oid = 'public.resolve_dispute_admin(uuid, public.dispute_status, text)'::regprocedure
     AND c.oid = 'public.disputes'::regclass;
  IF NOT coalesce(v_rpc_escribe, false) THEN
    RAISE EXCEPTION 'resolve_dispute_admin ya no podria escribir disputes con la politica de solo lectura';
  END IF;
END
$verify$;

-- C. Despues -----------------------------------------------------------------

-- Una disputa abierta y legitima, creada como postgres, para leer y resolver.
WITH nueva AS (
  INSERT INTO public.disputes (sale_confirmation_id, reporter_id, reported_id, motivo)
  VALUES (current_setting('c7.venta')::uuid, current_setting('c7.comprador')::uuid,
          current_setting('c7.vendedor')::uuid, '[ENSAYO C7] abierta')
  RETURNING id
)
SELECT set_config('c7.disputa', id::text, true) FROM nueva;

-- El tercero
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', current_setting('c7.tercero'), 'role', 'authenticated')::text, true);
SELECT pg_temp.c7_rechaza('C: el tercero inserta una disputa ya resuelta', format(
  'INSERT INTO public.disputes (sale_confirmation_id, reporter_id, reported_id, motivo, status)
   VALUES (%L, %L, %L, %L, %L)',
  current_setting('c7.venta'), current_setting('c7.tercero'), current_setting('c7.vendedor'),
  '[ENSAYO C7] tercero otra vez', 'resolved_buyer'), 'permission denied for table disputes%');
DO $tercero$
BEGIN
  IF EXISTS (SELECT 1 FROM public.disputes WHERE id = current_setting('c7.disputa')::uuid) THEN
    RAISE EXCEPTION 'C: el tercero ve una disputa ajena';
  END IF;
  BEGIN
    PERFORM public.resolve_dispute_admin(current_setting('c7.disputa')::uuid, 'resolved_buyer', 'no');
    RAISE EXCEPTION 'C: el tercero resolvio por RPC';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'forbidden: admin role required' THEN
      RAISE;
    END IF;
  END;
END
$tercero$;

-- El comprador (participante legitimo): tampoco escribe directo, pero lee.
SELECT set_config('request.jwt.claims',
  json_build_object('sub', current_setting('c7.comprador'), 'role', 'authenticated')::text, true);
SELECT pg_temp.c7_rechaza('C: el comprador inserta directo', format(
  'INSERT INTO public.disputes (sale_confirmation_id, reporter_id, reported_id, motivo)
   VALUES (%L, %L, %L, %L)',
  current_setting('c7.venta'), current_setting('c7.comprador'), current_setting('c7.vendedor'),
  '[ENSAYO C7] comprador'), 'permission denied for table disputes%');
SELECT pg_temp.c7_rechaza('C: el comprador se da la razon', format(
  'UPDATE public.disputes SET status = %L WHERE id = %L',
  'resolved_buyer', current_setting('c7.disputa')), 'permission denied for table disputes%');
DO $comprador$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.disputes WHERE id = current_setting('c7.disputa')::uuid) THEN
    RAISE EXCEPTION 'C: el comprador ya no ve su propia disputa';
  END IF;
END
$comprador$;

-- El vendedor (reportado): lee, no borra.
SELECT set_config('request.jwt.claims',
  json_build_object('sub', current_setting('c7.vendedor'), 'role', 'authenticated')::text, true);
SELECT pg_temp.c7_rechaza('C: el vendedor borra la disputa', format(
  'DELETE FROM public.disputes WHERE id = %L', current_setting('c7.disputa')),
  'permission denied for table disputes%');
DO $vendedor$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.disputes WHERE id = current_setting('c7.disputa')::uuid) THEN
    RAISE EXCEPTION 'C: el vendedor ya no ve la disputa en su contra';
  END IF;
END
$vendedor$;
RESET ROLE;

-- anon
SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
SELECT pg_temp.c7_rechaza('C: anon inserta', format(
  'INSERT INTO public.disputes (sale_confirmation_id, reporter_id, reported_id, motivo)
   VALUES (%L, %L, %L, %L)',
  current_setting('c7.venta'), current_setting('c7.tercero'), current_setting('c7.vendedor'),
  '[ENSAYO C7] anon'), 'permission denied for table disputes%');
RESET ROLE;

-- El admin: lee todo, no escribe directo, resuelve por RPC.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', current_setting('c7.admin'), 'role', 'authenticated')::text, true);
SELECT pg_temp.c7_rechaza('C: el admin inserta directo', format(
  'INSERT INTO public.disputes (sale_confirmation_id, reporter_id, reported_id, motivo)
   VALUES (%L, %L, %L, %L)',
  current_setting('c7.venta'), current_setting('c7.admin'), current_setting('c7.vendedor'),
  '[ENSAYO C7] admin'), 'permission denied for table disputes%');
SELECT pg_temp.c7_rechaza('C: el admin resuelve por REST, sin audit_log', format(
  'UPDATE public.disputes SET status = %L WHERE id = %L',
  'resolved_seller', current_setting('c7.disputa')), 'permission denied for table disputes%');
SELECT pg_temp.c7_rechaza('C: el admin borra por REST', format(
  'DELETE FROM public.disputes WHERE id = %L', current_setting('c7.disputa')),
  'permission denied for table disputes%');
DO $admin$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.disputes WHERE id = current_setting('c7.disputa')::uuid) THEN
    RAISE EXCEPTION 'C: el admin ya no ve las disputas (el panel se quedaria vacio)';
  END IF;
  IF public.resolve_dispute_admin(current_setting('c7.disputa')::uuid, 'closed', '[ENSAYO C7]')
     IS DISTINCT FROM current_setting('c7.disputa')::uuid THEN
    RAISE EXCEPTION 'C: el RPC no devolvio la disputa resuelta';
  END IF;
  BEGIN
    PERFORM public.resolve_dispute_admin(current_setting('c7.disputa')::uuid, 'resolved_buyer', 'otra');
    RAISE EXCEPTION 'C: el RPC resolvio dos veces la misma disputa';
  -- El RPC del staging (6-dic-2026) da este error con ERRCODE P0002
  -- (no_data_found); el de 20260521000001, con el P0001 por defecto.
  EXCEPTION WHEN raise_exception OR no_data_found THEN
    IF SQLERRM <> 'dispute not found or already resolved' THEN
      RAISE;
    END IF;
  END;
END
$admin$;
RESET ROLE;

DO $resuelta$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.disputes
     WHERE id = current_setting('c7.disputa')::uuid
       AND status = 'closed'
       AND admin_id = current_setting('c7.admin')::uuid
       AND resolved_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'C: la resolucion del RPC no quedo escrita';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.audit_log
     WHERE action = 'resolve_dispute'
       AND target_id = current_setting('c7.disputa')
       AND actor_id = current_setting('c7.admin')::uuid
  ) THEN
    RAISE EXCEPTION 'C: la resolucion no quedo en audit_log';
  END IF;
END
$resuelta$;

-- Segunda barrera: aunque alguien devolviera el GRANT de INSERT, ya no hay
-- politica que deje insertar, ni al cliente ni al admin.
GRANT INSERT ON public.disputes TO authenticated;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', current_setting('c7.tercero'), 'role', 'authenticated')::text, true);
SELECT pg_temp.c7_rechaza('C: el tercero con el GRANT devuelto', format(
  'INSERT INTO public.disputes (sale_confirmation_id, reporter_id, reported_id, motivo)
   VALUES (%L, %L, %L, %L)',
  current_setting('c7.venta'), current_setting('c7.tercero'), current_setting('c7.vendedor'),
  '[ENSAYO C7] segunda barrera'), 'new row violates row-level security policy%');
SELECT set_config('request.jwt.claims',
  json_build_object('sub', current_setting('c7.admin'), 'role', 'authenticated')::text, true);
SELECT pg_temp.c7_rechaza('C: el admin con el GRANT devuelto', format(
  'INSERT INTO public.disputes (sale_confirmation_id, reporter_id, reported_id, motivo)
   VALUES (%L, %L, %L, %L)',
  current_setting('c7.venta'), current_setting('c7.admin'), current_setting('c7.vendedor'),
  '[ENSAYO C7] segunda barrera admin'), 'new row violates row-level security policy%');
RESET ROLE;

SELECT 'PASS C7: antes un tercero insertaba una disputa resuelta; despues nadie del cliente escribe, '
       'participantes y admin leen, el admin resuelve por RPC con audit_log. Sin escritura persistente.'
       AS resultado;

ROLLBACK;
