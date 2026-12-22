-- Una cita guardada solo cambia de estado. La regla ya corre en produccion; aqui queda en las
-- migraciones, donde no estaba.
--
--   * El dia, la hora, la publicacion y las personas de una cita no cambian.
--   * Una cita cancelada o completada ya no cambia.
--   * Mientras la cita vive, sus notas se escriben y el servidor marca los recordatorios.
--
-- La funcion y su disparador son los que se leyeron en produccion el 22-dic-2026: alli no
-- cambia nada. En una base hecha desde el repo, los crea.
--
-- 20261222200000_citas_sin_encimarse cuenta con esta regla: como una cita no se mueve, le
-- basta con comparar los ratos al agendar.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261222220000_citas_solo_cambian_de_estado_rollback.sql
-- Prueba: scripts/test-citas-solo-cambian-de-estado-sql.ts

-- Freno: si en la base ya hay una funcion o un disparador con estos nombres, tienen que ser
-- los que se leyeron. Se compara sin los saltos de linea de Windows.
DO $freno$
DECLARE
  v_md5 text;
BEGIN
  SELECT md5(replace(p.prosrc, E'\r', '')) INTO v_md5
    FROM pg_proc p
   WHERE p.oid = to_regprocedure('public.appointments_guard_update()');
  IF v_md5 <> 'da80eee632fe9592e772653498b3dded' THEN
    RAISE EXCEPTION 'appointments_guard_update no es la que se esperaba (md5 %): no se aplico nada', v_md5;
  END IF;

  -- tgtype 19: BEFORE UPDATE, por fila. Sin columnas ni condicion, y encendido.
  IF EXISTS (
    SELECT 1 FROM pg_trigger t
     WHERE t.tgrelid = 'public.appointments'::regclass
       AND t.tgname = 'appointments_guard_update_trg'
       AND (t.tgfoid IS DISTINCT FROM to_regprocedure('public.appointments_guard_update()')
            OR t.tgtype <> 19 OR t.tgattr::text <> '' OR t.tgqual IS NOT NULL OR t.tgenabled <> 'O')) THEN
    RAISE EXCEPTION 'appointments_guard_update_trg no es el que se esperaba: no se aplico nada';
  END IF;
END
$freno$;

CREATE OR REPLACE FUNCTION public.appointments_guard_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.product_id IS DISTINCT FROM OLD.product_id
     OR NEW.buyer_id IS DISTINCT FROM OLD.buyer_id
     OR NEW.seller_id IS DISTINCT FROM OLD.seller_id
     OR NEW.appointment_date IS DISTINCT FROM OLD.appointment_date
     OR NEW.appointment_start IS DISTINCT FROM OLD.appointment_start
     OR NEW.appointment_end IS DISTINCT FROM OLD.appointment_end THEN
    RAISE EXCEPTION 'solo se puede cambiar el estado de la cita';
  END IF;
  IF OLD.status IN ('cancelled','completed') THEN
    RAISE EXCEPTION 'la cita ya esta % y no se puede modificar', OLD.status;
  END IF;
  RETURN NEW;
END;
$function$;

-- Como en produccion.
REVOKE EXECUTE ON FUNCTION public.appointments_guard_update() FROM PUBLIC;

CREATE OR REPLACE TRIGGER appointments_guard_update_trg
  BEFORE UPDATE ON public.appointments
  FOR EACH ROW
  EXECUTE FUNCTION public.appointments_guard_update();

DO $verify$
BEGIN
  IF (SELECT md5(replace(p.prosrc, E'\r', '')) FROM pg_proc p
       WHERE p.oid = to_regprocedure('public.appointments_guard_update()'))
     IS DISTINCT FROM 'da80eee632fe9592e772653498b3dded' THEN
    RAISE EXCEPTION 'appointments_guard_update no quedo como se esperaba';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger t
     WHERE t.tgrelid = 'public.appointments'::regclass
       AND t.tgname = 'appointments_guard_update_trg'
       AND t.tgfoid = 'public.appointments_guard_update()'::regprocedure
       AND t.tgtype = 19 AND t.tgenabled = 'O') THEN
    RAISE EXCEPTION 'falta el disparador que impide mover una cita';
  END IF;
END
$verify$;
