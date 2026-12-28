-- Una cita la leen quien compra, quien vende y administracion.
--
-- En produccion ya es asi: la regla se puso fuera del repo. Aqui queda escrita, para que una base
-- levantada solo con las migraciones no se quede con la del primer dia (20260412000001). En
-- produccion esta migracion no cambia nada.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica.
-- Reversion: docs/rollback/20261227001000_citas_las_ven_sus_dos_personas_rollback.sql.
-- Prueba: scripts/test-citas-las-ven-sus-dos-personas-sql.ts.

SET LOCAL lock_timeout = '5s';

DROP POLICY IF EXISTS "Anyone can view appointments" ON public.appointments;

DO $crea$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
     WHERE schemaname = 'public' AND tablename = 'appointments'
       AND policyname = 'Participants view appointments'
  ) THEN
    CREATE POLICY "Participants view appointments" ON public.appointments
      FOR SELECT TO authenticated USING (false);
  END IF;
END
$crea$;

ALTER POLICY "Participants view appointments" ON public.appointments
  TO authenticated
  USING (
    (SELECT auth.uid()) = buyer_id
    OR (SELECT auth.uid()) = seller_id
    OR public.has_role((SELECT auth.uid()), 'admin'::public.app_role)
  );

DO $verifica$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_policies
     WHERE schemaname = 'public' AND tablename = 'appointments'
       AND permissive = 'PERMISSIVE' AND cmd IN ('SELECT', 'ALL')
       AND (policyname <> 'Participants view appointments' OR cmd <> 'SELECT')
  ) THEN
    RAISE EXCEPTION 'appointments: hay otra regla de lectura. No se aplica nada.';
  END IF;
END
$verifica$;
