-- El cliente ya no escribe disputas: el admin las lee por su politica y las
-- resuelve por RPC.
--
-- Hallazgo C7 de la revision de seguridad de «Pago protegido + envios»
-- (6-dic-2026). El hueco existe hoy y no depende de pagos.
--
-- Por que: la politica «Users can create disputes» (20260320000013, reescrita
-- en 20260602000001) solo pedia auth.uid() = reporter_id. Con la sesion de
-- cualquier usuario, un POST a /rest/v1/disputes podia:
--   - abrir una disputa sobre CUALQUIER venta (sale_confirmation_id), sin ser
--     su comprador ni su vendedor;
--   - dirigirla contra CUALQUIER perfil (reported_id), que despues la ve por
--     la politica de SELECT;
--   - crearla ya «resuelta»: status, resolucion, admin_id y resolved_at son
--     columnas del admin, y nada en la tabla las protegia (ni REVOKE ni
--     permisos por columna).
-- Ademas, «Admin can manage disputes» era FOR ALL: con una sesion de admin se
-- podia editar o borrar una disputa por REST sin pasar por
-- resolve_dispute_admin, o sea sin dejar rastro en audit_log.
--
-- Ningun cliente escribe en disputes: no hay boton para abrirlas, y el panel
-- /admin/disputes solo lee (page.tsx) y resuelve con resolve_dispute_admin
-- (actions.ts), que es SECURITY DEFINER. Revisado con grep en apps/,
-- packages/, scripts/ y supabase/functions el 6-dic-2026. Cuando exista el
-- boton, entrara por un RPC abrir_disputa que valide participante,
-- contraparte, estado y plazo; esta migracion no lo construye.
--
-- Que hace:
--   1. Quita la politica de INSERT.
--   2. Deja la politica del admin en solo lectura: mismo USING, FOR SELECT.
--   3. Les quita a PUBLIC, anon y authenticated todo privilegio de escritura
--      sobre la tabla. El REVOKE de tabla arrastra los permisos por columna.
--   4. Comprueba su propio trabajo y aborta si algo no cuajo.
--
-- Que NO cambia: el SELECT de los participantes y del admin;
-- resolve_dispute_admin y su EXECUTE; delete_user_data y los ON DELETE
-- CASCADE (corren como dueno de la tabla); service_role.
--
-- Reversion: docs/rollback/20261206004100_el_cliente_no_escribe_disputas_rollback.sql
-- Idempotente.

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

-- Prueba de humo (leccion 2 del CLAUDE.md: con SET LOCAL ROLE, no solo con
-- set_config, porque el SQL Editor corre como postgres y se salta la RLS).
-- La version completa, con el antes y el despues, esta en
-- scripts/staging/ensayar-disputas-sin-insert.sql.
--
--   BEGIN;
--   SET LOCAL ROLE authenticated;
--   SET LOCAL request.jwt.claims = '{"sub":"<uuid de un tercero>","role":"authenticated"}';
--   INSERT INTO public.disputes (sale_confirmation_id, reporter_id, reported_id, motivo, status)
--   VALUES ('<venta ajena>', '<uuid de un tercero>', '<vendedor>', 'prueba', 'resolved_buyer');
--   -- esperado: ERROR 42501 permission denied for table disputes
--   ROLLBACK;
--
--   BEGIN;
--   SET LOCAL ROLE authenticated;
--   SET LOCAL request.jwt.claims = '{"sub":"<uuid de un admin>","role":"authenticated"}';
--   SELECT public.resolve_dispute_admin('<disputa abierta>', 'closed', 'prueba');
--   -- esperado: devuelve el id; la disputa queda en closed y hay fila en audit_log
--   ROLLBACK;
