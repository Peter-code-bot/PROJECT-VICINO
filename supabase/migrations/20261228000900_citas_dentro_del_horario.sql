-- Una cita nueva cae dentro del horario de la publicación y dura lo que su turno.
--
--   "Citas dentro del horario"
--       Empieza cuando ya se atiende y termina, a más tardar, al cierre. Es una política RESTRICTIVA: se suma a las que
--       ya hay, que no cambian. Leer, cancelar y completar citas sigue igual, y las que ya estaban se quedan aunque
--       quien vende cambie después su horario.
--
-- Acepta todos los turnos que ofrece la hoja de agendar (turnosDeLaJornada, en apps/web/lib/citas/turnos.ts) y cuenta
-- como ella:
--   * Si cierra a una hora menor que la de abrir, el horario pasa de medianoche. De 20:00 a 02:00 caben las 23:00 y la
--     1:00, que ya es del día siguiente.
--   * La última cita puede terminar justo al cierre. Cerrar a medianoche es 00:00 o 24:00.
--   * Con la misma hora de inicio y de fin el horario está sin llenar: no hay ningún turno.
--   * Lo que falta es lo de siempre: de 9 a 18, en citas de una hora.
--   * El horario cuenta hasta el minuto. Una cita a las 24:00 es la de las 0:00 del día siguiente, y así se guarda.
--
-- No pide que la hora sea la de un turno: si quien vende recorre su horario, otra hora que quepa en él también sirve.
--
-- ORDEN CON LA WEB: da igual. La hoja de antes ofrece los mismos turnos, y la nueva, si el horario cambió mientras
-- estaba abierta, lo explica y lo vuelve a leer.
-- No quita nada y se puede repetir. Sin BEGIN/COMMIT: la transacción la pone quien la aplica.
-- Reversión: docs/rollback/20261228000900_citas_dentro_del_horario_rollback.sql
-- Prueba: scripts/test-citas-dentro-del-horario-sql.ts

SET LOCAL lock_timeout = '5s';

-- Las dos tablas, en el orden en que las toma quien aparta una cita. La de publicaciones solo se lee.
LOCK TABLE public.appointments IN ACCESS EXCLUSIVE MODE;
LOCK TABLE public.products_services IN ACCESS SHARE MODE;

DO $crea$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
     WHERE schemaname = 'public' AND tablename = 'appointments'
       AND policyname = 'Citas dentro del horario'
  ) THEN
    CREATE POLICY "Citas dentro del horario" ON public.appointments
      AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (false);
  END IF;
END
$crea$;

-- La hora menos la de abrir es cuánto lleva abierto cuando empieza la cita: en time la resta da la vuelta a medianoche,
-- y la 1:00 lleva 5 horas si abrió a las 20:00. Con lo que dura, tiene que caber en lo que se queda abierto.
ALTER POLICY "Citas dentro del horario" ON public.appointments
  TO authenticated
  WITH CHECK (EXISTS (
    SELECT 1
      FROM public.products_services p
     CROSS JOIN LATERAL (SELECT
             date_trunc('minute', coalesce(p.appointment_start_time, '09:00')::interval) AS abre,
             date_trunc('minute', coalesce(p.appointment_end_time, '18:00')::interval) AS cierra,
             make_interval(mins => coalesce(p.appointment_duration_minutes, 60)) AS dura) h
     WHERE p.id = appointments.product_id
       AND appointments.appointment_start < '24:00'
       AND appointments.appointment_end = appointments.appointment_start + h.dura
       AND (appointments.appointment_start - h.abre)::interval + h.dura
           <= h.cierra - h.abre + CASE WHEN h.cierra < h.abre THEN interval '24 hours' ELSE interval '0' END
  ));

DO $verifica$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
     WHERE schemaname = 'public' AND tablename = 'appointments'
       AND policyname = 'Citas dentro del horario'
       AND permissive = 'RESTRICTIVE' AND cmd = 'INSERT'
  ) THEN
    RAISE EXCEPTION 'appointments: ya hay otra regla con el nombre "Citas dentro del horario". No se aplica nada.';
  END IF;
END
$verifica$;

NOTIFY pgrst, 'reload schema';
