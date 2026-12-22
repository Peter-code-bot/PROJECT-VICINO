-- Dos citas vivas de una misma publicacion no comparten ni un minuto.
--
-- Hasta hoy la base solo impedia repetir la hora de inicio (appointments_slot_activo_uniq).
-- Si quien vende cambia la duracion, los turnos se recorren y una cita nueva puede caer
-- encima de otra que empieza a otra hora.
--
--   * Al agendar se compara el rato completo. Si se cruza sale 23505, el mismo codigo que ya
--     daba el indice, y la app contesta «Ese horario acaba de ocuparse».
--   * La hora de fin la pone la base con la duracion de la publicacion. Una hora de fin igual
--     o menor que la de inicio es del dia siguiente.
--   * Una cita cancelada libera su rato; una completada no. Es la regla del indice.
--   * Dos publicaciones distintas de la misma persona a la misma hora siguen permitidas.
--   * get_booked_ranges da los ratos apartados de una publicacion, sin decir de quien son.
--   * get_booked_slots queda registrada aqui: estaba en la base y no en las migraciones. Con
--     la misma salida y los mismos permisos, ahora cuenta tambien las completadas.
--
-- No toca las citas que ya estan. Cambiarlas de hora no se puede: lo impide el disparador
-- appointments_guard_update_trg, y por eso basta con mirar al agendar. Ese disparador esta en
-- la base y no en las migraciones: comprobar que sigue ahi antes de aplicar.
--
-- Orden con la app: primero esta migracion. La app nueva pregunta por get_booked_ranges y sin
-- ella no ofrece horarios. La app de antes sigue funcionando con la migracion puesta.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261222200000_citas_sin_encimarse_rollback.sql
-- Prueba: scripts/test-citas-sin-encimarse-sql.ts

-- Freno: solo se reemplaza la get_booked_slots que se leyo en produccion el 22-dic-2026, o
-- la de esta misma migracion. Si no existe, se crea. Se compara sin los saltos de linea de
-- Windows.
DO $freno$
DECLARE
  v_md5 text;
BEGIN
  SELECT md5(replace(p.prosrc, E'\r', '')) INTO v_md5
    FROM pg_proc p
   WHERE p.oid = to_regprocedure('public.get_booked_slots(uuid, date)');
  IF v_md5 NOT IN ('4f1c767e294e827a430c990fa98b7c73', '5fae750cf0227d721a8a570e86804870') THEN
    RAISE EXCEPTION 'get_booked_slots no es la que se esperaba (md5 %): no se aplico nada', v_md5;
  END IF;
END
$freno$;

CREATE OR REPLACE FUNCTION public.get_booked_slots(p_product_id uuid, p_date date)
RETURNS TABLE(appointment_start time without time zone)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT a.appointment_start FROM public.appointments a
  WHERE a.product_id = p_product_id AND a.appointment_date = p_date AND a.status <> 'cancelled';
$function$;

-- Los permisos que ya tenia en produccion.
REVOKE EXECUTE ON FUNCTION public.get_booked_slots(uuid, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_booked_slots(uuid, date) TO anon, authenticated, service_role;

-- Con el dia anterior y el siguiente: una cita de noche alcanza al otro dia.
CREATE OR REPLACE FUNCTION public.get_booked_ranges(p_product_id uuid, p_date date)
RETURNS TABLE(appointment_date date, appointment_start time without time zone, appointment_end time without time zone)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $fn$
  SELECT a.appointment_date, a.appointment_start, a.appointment_end
    FROM public.appointments a
   WHERE a.product_id = p_product_id
     AND a.appointment_date BETWEEN p_date - 1 AND p_date + 1
     AND a.status <> 'cancelled'
   ORDER BY a.appointment_date, a.appointment_start;
$fn$;

REVOKE EXECUTE ON FUNCTION public.get_booked_ranges(uuid, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_booked_ranges(uuid, date) TO authenticated, service_role;

-- SECURITY DEFINER porque quien agenda solo puede leer sus propias citas.
CREATE OR REPLACE FUNCTION public.appointments_sin_encimarse()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_desde timestamp := NEW.appointment_date + NEW.appointment_start;
  v_hasta timestamp;
BEGIN
  -- Una a la vez por publicacion: si dos personas confirman juntas, la segunda espera y ya
  -- ve la cita de la primera.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('citas:' || NEW.product_id::text, 0));

  v_hasta := v_desde + interval '1 minute' * coalesce(
    (SELECT p.appointment_duration_minutes FROM public.products_services p WHERE p.id = NEW.product_id), 60);
  NEW.appointment_end := v_hasta::time;

  IF EXISTS (
    SELECT 1
      FROM public.appointments a
     WHERE a.product_id = NEW.product_id
       AND a.appointment_date BETWEEN NEW.appointment_date - 1 AND NEW.appointment_date + 1
       AND a.status <> 'cancelled'
       AND tsrange(v_desde, v_hasta) && tsrange(
             a.appointment_date + a.appointment_start,
             a.appointment_date + a.appointment_end
               + CASE WHEN a.appointment_end <= a.appointment_start THEN interval '1 day' ELSE interval '0' END)
  ) THEN
    RAISE EXCEPTION 'ese horario ya esta ocupado' USING ERRCODE = 'unique_violation';
  END IF;
  RETURN NEW;
END;
$fn$;

-- Funcion interna de disparador, nunca RPC. PostgreSQL comprueba EXECUTE al crear el
-- disparador, no en cada cita: revocarlo no rompe el agendar.
REVOKE EXECUTE ON FUNCTION public.appointments_sin_encimarse() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER appointments_sin_encimarse_trg
  BEFORE INSERT ON public.appointments
  FOR EACH ROW
  EXECUTE FUNCTION public.appointments_sin_encimarse();

DO $verify$
BEGIN
  IF (SELECT md5(replace(p.prosrc, E'\r', '')) FROM pg_proc p
       WHERE p.oid = to_regprocedure('public.get_booked_slots(uuid, date)'))
     IS DISTINCT FROM '5fae750cf0227d721a8a570e86804870' THEN
    RAISE EXCEPTION 'get_booked_slots no quedo como se esperaba';
  END IF;
  IF NOT has_function_privilege('authenticated', 'public.get_booked_ranges(uuid, date)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.get_booked_ranges(uuid, date)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.appointments_sin_encimarse()', 'EXECUTE') THEN
    RAISE EXCEPTION 'los permisos de las funciones nuevas no son los que se esperaban';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger t
     WHERE t.tgrelid = 'public.appointments'::regclass
       AND t.tgname = 'appointments_sin_encimarse_trg'
       AND t.tgfoid = 'public.appointments_sin_encimarse()'::regprocedure
       AND t.tgenabled = 'O') THEN
    RAISE EXCEPTION 'falta el disparador que compara los ratos';
  END IF;
END
$verify$;
