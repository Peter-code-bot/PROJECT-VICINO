-- Una persona agenda hasta 20 citas por hora y tiene hasta 30 por venir con cada vendedor; y una cita nueva nace confirmada.
--
-- La hora, los dias, el horario y la suspension ya los cuidan las reglas de la tabla. Cuantas, no. Se cuentan tambien las canceladas
-- de la ultima hora: cancelar y volver a agendar avisa igual a quien atiende.
--
-- Lo que la app no manda al agendar (estado, fecha de alta y recordatorios) lo pone la base. La nota, hasta 2,000 letras.
--
-- Guardada, una de sus dos personas solo la puede cancelar, que es lo unico que ofrece la app. Darla por hecha antes de tiempo le
-- quitaba a la otra cancelarla y sus recordatorios. El servidor sigue anotando los recordatorios mandados.
--
-- `bookings` es de antes de `appointments`: esta vacia y ninguna pantalla la usa. La app deja de poder escribir ahi.
--
-- ORDEN CON LA WEB: ninguno. La de hoy, con PT429, dice «No se pudo agendar la cita. Intenta de nuevo»; la nueva dice el motivo.
--
-- Que NO cambia: las citas ya guardadas, quien las lee ni quien las cambia. Lo que escribe el servidor (sin sesion) sigue igual.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261231007600_citas_con_tope_por_persona_rollback.sql
-- Prueba: scripts/test-citas-con-tope-por-persona-sql.ts

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.appointments_con_tope()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_quien uuid := auth.uid();
BEGIN
  IF v_quien IS NULL THEN
    RETURN NEW;
  END IF;

  NEW.status := 'confirmed';
  NEW.created_at := pg_catalog.now();
  NEW.reminder_1d_sent := false;
  NEW.reminder_1h_sent := false;
  IF pg_catalog.char_length(NEW.notes) > 2000 THEN
    RAISE EXCEPTION 'La nota de la cita es muy larga.' USING ERRCODE = '22023';
  END IF;

  -- Una detras de otra por persona, para que dos a la vez se vean.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('citas:ritmo:' || v_quien::text, 0));

  IF (SELECT count(*) FROM public.appointments a
       WHERE a.buyer_id = v_quien AND a.created_at > pg_catalog.now() - interval '1 hour') >= 20 THEN
    RAISE EXCEPTION 'Agendaste muchas citas seguidas. Espera una hora e intenta de nuevo.' USING ERRCODE = 'PT429';
  END IF;

  IF (SELECT count(*) FROM public.appointments a
       WHERE a.buyer_id = v_quien AND a.seller_id = NEW.seller_id AND a.status = 'confirmed'
         AND a.appointment_date + a.appointment_start > pg_catalog.now() AT TIME ZONE 'America/Mexico_City') >= 30 THEN
    RAISE EXCEPTION 'Ya tienes 30 citas por venir con este vendedor.' USING ERRCODE = 'PT429';
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.appointments_con_tope() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER appointments_con_tope_trg
  BEFORE INSERT ON public.appointments
  FOR EACH ROW EXECUTE FUNCTION public.appointments_con_tope();

CREATE OR REPLACE FUNCTION public.appointments_solo_se_cancela()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF auth.uid() IS NOT NULL AND (
       (NEW.status IS DISTINCT FROM OLD.status AND NEW.status IS DISTINCT FROM 'cancelled')
       OR NEW.id IS DISTINCT FROM OLD.id
       OR NEW.notes IS DISTINCT FROM OLD.notes
       OR NEW.created_at IS DISTINCT FROM OLD.created_at
       OR NEW.reminder_1d_sent IS DISTINCT FROM OLD.reminder_1d_sent
       OR NEW.reminder_1h_sent IS DISTINCT FROM OLD.reminder_1h_sent) THEN
    RAISE EXCEPTION 'una cita solo se puede cancelar' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.appointments_solo_se_cancela() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER appointments_solo_se_cancela_trg
  BEFORE UPDATE ON public.appointments
  FOR EACH ROW EXECUTE FUNCTION public.appointments_solo_se_cancela();

REVOKE INSERT, UPDATE ON public.bookings FROM anon, authenticated;

DO $despues$
BEGIN
  IF has_function_privilege('authenticated', 'public.appointments_con_tope()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.appointments_solo_se_cancela()', 'EXECUTE')
     OR has_any_column_privilege('authenticated', 'public.bookings', 'INSERT, UPDATE')
     OR has_any_column_privilege('anon', 'public.bookings', 'INSERT, UPDATE') THEN
    RAISE EXCEPTION 'citas: los permisos no quedaron como se esperaba. No se aplica nada.';
  END IF;
END
$despues$;
