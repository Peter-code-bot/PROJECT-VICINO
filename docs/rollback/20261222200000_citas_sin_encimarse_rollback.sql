-- Reversion de 20261222200000_citas_sin_encimarse.sql
--
-- Devuelve get_booked_slots a como estaba en produccion el 22-dic-2026, quita el disparador,
-- su funcion y get_booked_ranges, y borra la version del ledger. Los permisos de
-- get_booked_slots no cambiaron. No toca las citas: conservan su hora de fin.
--
-- Primero se revierte la app: la nueva pregunta por get_booked_ranges y sin ella no ofrece
-- horarios.
--
-- Se corre a mano como postgres, entera: el BEGIN y el COMMIT la hacen una sola transaccion.
-- Se puede correr dos veces.

BEGIN;

SET LOCAL lock_timeout = '5s';

DROP TRIGGER IF EXISTS appointments_sin_encimarse_trg ON public.appointments;
DROP FUNCTION IF EXISTS public.appointments_sin_encimarse();
DROP FUNCTION IF EXISTS public.get_booked_ranges(uuid, date);

CREATE OR REPLACE FUNCTION public.get_booked_slots(p_product_id uuid, p_date date)
RETURNS TABLE(appointment_start time without time zone)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT a.appointment_start FROM public.appointments a
  WHERE a.product_id = p_product_id AND a.appointment_date = p_date AND a.status = 'confirmed';
$function$;

DELETE FROM supabase_migrations.schema_migrations
 WHERE version = '20261222200000';

COMMIT;
