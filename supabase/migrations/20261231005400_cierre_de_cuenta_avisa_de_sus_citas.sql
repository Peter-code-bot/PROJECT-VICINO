-- Al cerrar una cuenta, la otra persona de cada cita confirmada lee en su campana que esa cita se canceló.
--
-- La cita se va con la cuenta (su fila lleva el id de quien se va), y con ella el rato vuelve a quedar libre. Quien se queda recibe
-- un aviso por cita, con el día y la hora, sin decir quién era ni qué publicación.
--
--   * Solo las confirmadas que todavía no empiezan, en hora de Puebla.
--   * Va con el tipo 'cita_cancelada', que la campana ya sabe pintar; sin el id de la cita, abre la lista de citas.
--   * Si el aviso no se puede guardar, la cuenta se cierra igual y queda en el registro de Postgres.
--   * El resumen que se archiva dice cuántas citas se fueron y cuántas se avisaron.
--
-- delete_user_data queda como está en esta base, con eso de más antes de que se vayan sus publicaciones.
--
-- ORDEN CON LA WEB: da igual. La web no cambia.
--
-- FRENO. La baja tiene que ser la que dejó 20261231001100, o esta.
--
-- Sin BEGIN/COMMIT: la transacción la pone quien la aplica. Se puede repetir.
-- Reversión: docs/rollback/20261231005400_cierre_de_cuenta_avisa_de_sus_citas_rollback.sql
-- Prueba: scripts/test-cierre-de-cuenta-avisa-de-sus-citas-sql.ts

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v_md5 TEXT := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
                  WHERE p.oid = to_regprocedure('public.delete_user_data(uuid)'));
BEGIN
  IF v_md5 IS NULL OR v_md5 NOT IN ('c781d3c2d1be96fb91e03a1f4947813e', 'be7dd66e213052c57d03ed3633e9e335') THEN
    RAISE EXCEPTION 'delete_user_data no es la revisada (md5 %). No se aplica nada.', v_md5;
  END IF;
END
$freno$;

DO $baja$
DECLARE
  c_antes CONSTANT TEXT := '-- Products and services';
  v_hoy   TEXT := pg_catalog.pg_get_functiondef('public.delete_user_data(uuid)'::regprocedure);
BEGIN
  IF strpos(v_hoy, 'citas_avisadas') = 0 THEN
    EXECUTE replace(v_hoy, c_antes, $nuevo$-- Sus citas (20261231005400): a la otra persona se le avisa que la suya ya no va. Si el aviso falla, la baja sigue.
  BEGIN
    INSERT INTO public.notifications (user_id, tipo, titulo, mensaje, data)
    SELECT CASE WHEN a.buyer_id = target_user_id THEN a.seller_id ELSE a.buyer_id END, 'cita_cancelada', 'Cita cancelada',
           'Se canceló tu cita del ' || to_char(a.appointment_date, 'DD/MM') || ' a las '
             || to_char(a.appointment_start, 'HH12:MI AM') || ': la otra persona cerró su cuenta.',
           jsonb_build_object('appointment_date', a.appointment_date, 'appointment_start', a.appointment_start)
      FROM public.appointments a
     WHERE (a.buyer_id = target_user_id OR a.seller_id = target_user_id)
       AND a.buyer_id <> a.seller_id
       AND a.status = 'confirmed'
       AND a.appointment_date + a.appointment_start > now() AT TIME ZONE 'America/Mexico_City';
    GET DIAGNOSTICS cnt = ROW_COUNT;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'no se pudo avisar de las citas de una cuenta que se cierra: % (sqlstate %)', SQLERRM, SQLSTATE;
    cnt := 0;
  END;
  deleted_summary := deleted_summary || jsonb_build_object('citas_avisadas', cnt);

  DELETE FROM public.appointments
    WHERE buyer_id = target_user_id OR seller_id = target_user_id;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  deleted_summary := deleted_summary || jsonb_build_object('appointments', cnt);

  $nuevo$ || c_antes);
  END IF;
END
$baja$;

-- Lo que tiene que quedar. Si algo no cuadra, no se aplica nada.
DO $verify$
DECLARE
  v_rol TEXT;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                  WHERE p.oid = to_regprocedure('public.delete_user_data(uuid)') AND p.prosecdef
                    AND md5(replace(p.prosrc, chr(13), '')) = 'be7dd66e213052c57d03ed3633e9e335'
                    AND p.proconfig @> ARRAY['search_path=public']) THEN
    RAISE EXCEPTION 'delete_user_data: no quedó como se esperaba';
  END IF;
  FOREACH v_rol IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF has_function_privilege(v_rol, 'public.delete_user_data(uuid)', 'EXECUTE') THEN
      RAISE EXCEPTION 'delete_user_data: % no la debe poder llamar', v_rol;
    END IF;
  END LOOP;
  IF NOT has_function_privilege('service_role', 'public.delete_user_data(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'delete_user_data: service_role ya no la puede llamar';
  END IF;
END
$verify$;
