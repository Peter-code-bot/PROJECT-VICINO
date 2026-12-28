-- Reversion de 20261231004200_verificaciones_se_deciden_con_sus_funciones.sql.
-- Deja la politica del admin sin su WITH CHECK, como estaba. No toca ninguna solicitud. La web no cambia.
-- Se corre a mano como postgres, entera; se puede repetir.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- Un WITH CHECK no se puede quitar con ALTER: se vuelve a crear con el mismo USING y para el mismo rol.
DROP POLICY IF EXISTS "Admin can manage verifications" ON public.seller_verification;
CREATE POLICY "Admin can manage verifications" ON public.seller_verification
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.user_roles
       WHERE user_id = (SELECT auth.uid()) AND role = 'admin'
    )
  );

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231004200';

COMMIT;
