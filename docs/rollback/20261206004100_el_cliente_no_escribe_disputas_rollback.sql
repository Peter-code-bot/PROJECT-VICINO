-- Reversion de 20261206004100_el_cliente_no_escribe_disputas. Se corre a mano.
-- ADVERTENCIA: vuelve a abrir el hueco C7. Cualquier usuario con sesion podria
-- otra vez insertar disputas sobre ventas ajenas, contra cualquier perfil y ya
-- «resueltas», y el admin volveria a poder editarlas por REST sin audit_log.
-- Usarla solo si el cierre rompe algo y mientras se arregla de otra forma.
-- Devuelve las politicas de 20260602000001 y los privilegios de escritura que
-- anon y authenticated tenian antes. TRUNCATE no: se lo quito
-- 20260826360000_truncate_no_es_para_anon en todo public (TRUNCATE se salta la
-- RLS) y no debe volver con esta reversion.
-- La version 20261206004100 se queda en el ledger y scripts/apply-migration.mjs
-- no la reaplica: para volver a cerrar el hueco hace falta una migracion nueva.

begin;
DROP POLICY IF EXISTS disputes_admin_lectura ON public.disputes;

DROP POLICY IF EXISTS "Admin can manage disputes" ON public.disputes;
CREATE POLICY "Admin can manage disputes" ON public.disputes
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.user_roles
       WHERE user_id = (select auth.uid()) AND role = 'admin'
    )
  );

DROP POLICY IF EXISTS "Users can create disputes" ON public.disputes;
CREATE POLICY "Users can create disputes" ON public.disputes
  FOR INSERT TO authenticated
  WITH CHECK ((select auth.uid()) = reporter_id);

GRANT INSERT, UPDATE, DELETE, REFERENCES, TRIGGER
  ON public.disputes TO anon, authenticated;
commit;
