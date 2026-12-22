-- Una cita se agenda de hoy a 180 dias, en fecha de Puebla.
--
-- La hoja para agendar ofrece los mismos dias (DIAS_PARA_AGENDAR en
-- apps/web/components/product/appointment-scheduler.tsx). Aqui cabe uno mas, el 181: el ultimo dia
-- puede tener turnos de la madrugada siguiente, y quien abre la hoja a las 23:59 confirma ya mañana.
--
-- Es una politica RESTRICTIVA: se suma a "Buyers can book appointments", que no cambia. Solo mira lo
-- que se agenda desde la app; cancelar, completar y leer citas sigue igual, tengan la fecha que tengan.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica.
-- Reversion: docs/rollback/20261223235000_citas_hasta_seis_meses_rollback.sql.
-- Prueba: scripts/test-citas-hasta-seis-meses-sql.ts.

SET LOCAL lock_timeout = '5s';

CREATE POLICY "Citas de hoy a 180 dias" ON public.appointments
  AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (
    appointment_date BETWEEN (now() AT TIME ZONE 'America/Mexico_City')::date
                         AND (now() AT TIME ZONE 'America/Mexico_City')::date + 181
  );
