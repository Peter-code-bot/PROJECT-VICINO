-- Revierte 20261231005400_cierre_de_cuenta_avisa_de_sus_citas.sql: al cerrar una cuenta, sus citas se van sin aviso. Los avisos
-- ya guardados se quedan. Se puede repetir.

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v_md5 TEXT := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
                  WHERE p.oid = to_regprocedure('public.delete_user_data(uuid)'));
BEGIN
  IF v_md5 IS NULL OR v_md5 NOT IN ('be7dd66e213052c57d03ed3633e9e335', 'c781d3c2d1be96fb91e03a1f4947813e') THEN
    RAISE EXCEPTION 'delete_user_data no es la que dejó la migración (md5 %). No se revierte nada.', v_md5;
  END IF;
END
$freno$;

-- Se le quita lo que se le agregó; lo demás queda como está. Sin contar los finales de línea.
DO $baja$
BEGIN
  EXECUTE replace(replace(pg_catalog.pg_get_functiondef('public.delete_user_data(uuid)'::regprocedure), chr(13), ''),
                  replace($nuevo$-- Sus citas (20261231005400): a la otra persona se le avisa que la suya ya no va. Si el aviso falla, la baja sigue.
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

  $nuevo$, chr(13), ''), '');
  IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_catalog.pg_proc WHERE oid = 'public.delete_user_data(uuid)'::regprocedure)
     <> 'c781d3c2d1be96fb91e03a1f4947813e' THEN
    RAISE EXCEPTION 'delete_user_data no regresó a como estaba.';
  END IF;
END
$baja$;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231005400';

COMMIT;
