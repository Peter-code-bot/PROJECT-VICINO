-- Quien da citas elige qué días atiende, en cada publicación.
--
--   products_services.appointment_days
--       Los días que atiende: 1 es lunes y 7 es domingo. NULL son todos, así que lo publicado hasta hoy no cambia.
--   "Citas en dias de atencion"
--       Una cita nueva en un día que no se atiende no entra. Es una política RESTRICTIVA: se suma a las que ya hay,
--       que no cambian. Leer, cancelar y completar citas sigue igual, y las que ya estaban en un día que luego se
--       apaga se quedan.
--
-- El día es el de la fecha de la cita, que ya se guarda en hora de Puebla: la zona horaria de la base no lo mueve. Si
-- el horario pasa de medianoche (de 20:00 a 02:00), un turno de la madrugada es del día en que empezó la jornada. La
-- web cuenta igual: diaDelTurno, en apps/web/lib/citas/dias-de-atencion.ts.
--
-- Los días festivos, las vacaciones y un horario distinto por día caben después, sin cambiar esta columna.
--
-- ORDEN CON LA WEB: primero esta migración. Al revés también sirve: sin la columna, la web publica y enseña todo como
-- hasta ahora, y a quien elige sus días le dice que eso falta.
-- No quita nada y se puede repetir. Sin BEGIN/COMMIT: la transacción la pone quien la aplica.
-- Reversión: docs/rollback/20261228000400_dias_de_atencion_rollback.sql
-- Prueba: scripts/test-dias-de-atencion-sql.ts

SET LOCAL lock_timeout = '5s';

-- Las dos tablas de una vez, en el orden en que las toma quien aparta una cita.
LOCK TABLE public.appointments, public.products_services IN ACCESS EXCLUSIVE MODE;

ALTER TABLE public.products_services ADD COLUMN IF NOT EXISTS appointment_days smallint[];

COMMENT ON COLUMN public.products_services.appointment_days IS
  'Días que atiende citas: 1 es lunes y 7 es domingo. NULL son todos.';

DO $valida$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.products_services'::regclass
       AND conname = 'products_services_appointment_days_validos'
  ) THEN
    ALTER TABLE public.products_services ADD CONSTRAINT products_services_appointment_days_validos
      CHECK (cardinality(appointment_days) BETWEEN 1 AND 7
             AND array_ndims(appointment_days) = 1
             AND appointment_days <@ ARRAY[1, 2, 3, 4, 5, 6, 7]::smallint[]);
  END IF;
END
$valida$;

-- Los permisos de products_services van columna por columna y una columna nueva no los hereda. La regla de abajo la lee
-- con los permisos de quien agenda.
GRANT SELECT (appointment_days), INSERT (appointment_days), UPDATE (appointment_days)
  ON public.products_services TO authenticated;

DO $crea$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
     WHERE schemaname = 'public' AND tablename = 'appointments'
       AND policyname = 'Citas en dias de atencion'
  ) THEN
    CREATE POLICY "Citas en dias de atencion" ON public.appointments
      AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (false);
  END IF;
END
$crea$;

-- Las horas que faltan son las de siempre: de 9 a 18.
ALTER POLICY "Citas en dias de atencion" ON public.appointments
  TO authenticated
  WITH CHECK (EXISTS (
    SELECT 1 FROM public.products_services p
     WHERE p.id = appointments.product_id
       AND (p.appointment_days IS NULL
            OR extract(isodow FROM appointments.appointment_date
                 - CASE WHEN coalesce(p.appointment_end_time, '18:00') < coalesce(p.appointment_start_time, '09:00')
                         AND appointments.appointment_start < coalesce(p.appointment_end_time, '18:00')
                        THEN 1 ELSE 0 END)::smallint = ANY (p.appointment_days))
  ));

DO $verifica$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
     WHERE schemaname = 'public' AND tablename = 'appointments'
       AND policyname = 'Citas en dias de atencion'
       AND permissive = 'RESTRICTIVE' AND cmd = 'INSERT'
  ) THEN
    RAISE EXCEPTION 'appointments: ya hay otra regla con el nombre "Citas en dias de atencion". No se aplica nada.';
  END IF;
END
$verifica$;

NOTIFY pgrst, 'reload schema';
