-- ===========================================================================
-- Reversion de 20261221204500_baja_conserva_reportes.sql
--
-- Vuelve a la llave ON DELETE CASCADE y al umbral que contaba todos los
-- reportes. Devuelve tambien el problema: quien haya reportado por seguridad
-- infantil no podra terminar su baja.
--
-- No borra ni cambia reportes. Si desde entonces alguna cuenta se dio de baja,
-- sus reportes estan sin persona y la columna no puede volver a ser NOT NULL:
-- se queda anulable y se avisa con cuantos. No es un estorbo: la columna
-- anulable sola no cambia nada, porque la politica de alta sigue pidiendo
-- persona. Con el umbral de antes esos reportes vuelven a sumar para ocultar.
--
-- Se aplica a mano y entera: el BEGIN y el COMMIT la hacen una sola
-- transaccion. Se puede correr dos veces. La fila de esta migracion en
-- supabase_migrations.schema_migrations se quita aparte.
-- ===========================================================================
BEGIN;

SET LOCAL lock_timeout = '5s';

DO $preflight$
DECLARE
  v_cuerpo text;
BEGIN
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_cuerpo
    FROM pg_proc p
   WHERE p.oid = to_regprocedure('public.auto_hide_on_threshold()');
  IF v_cuerpo IS NULL OR v_cuerpo NOT IN ('d68dcec598d7ae99ebea1f93f25d39c8', 'c0561f98a3610ac3ce139ce2ed1194f0') THEN
    RAISE EXCEPTION 'auto_hide_on_threshold no es la conocida (md5 %): otra migracion la cambio despues', v_cuerpo;
  END IF;
END
$preflight$;

ALTER TABLE public.reports DROP CONSTRAINT IF EXISTS reports_reporter_id_fkey;
ALTER TABLE public.reports
  ADD CONSTRAINT reports_reporter_id_fkey
  FOREIGN KEY (reporter_id) REFERENCES auth.users(id) ON DELETE CASCADE;

DO $columna$
DECLARE
  v_sueltos bigint;
BEGIN
  SELECT count(*) INTO v_sueltos FROM public.reports WHERE reporter_id IS NULL;
  IF v_sueltos = 0 THEN
    ALTER TABLE public.reports ALTER COLUMN reporter_id SET NOT NULL;
  ELSE
    RAISE NOTICE 'reports.reporter_id se queda anulable: hay % reporte(s) de cuentas ya borradas', v_sueltos;
  END IF;
END
$columna$;

COMMENT ON COLUMN public.reports.reporter_id IS NULL;

CREATE OR REPLACE FUNCTION public.auto_hide_on_threshold()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  cnt INT;
BEGIN
  IF NEW.reason = 'child_safety'::report_reason THEN
    RETURN NEW;
  END IF;

  SELECT COUNT(*) INTO cnt
    FROM public.reports
   WHERE target_type = NEW.target_type
     AND target_id = NEW.target_id
     AND status IN ('pending', 'reviewed');

  IF cnt >= 3 THEN
    IF NEW.target_type = 'listing'::report_target_type THEN
      UPDATE public.products_services
         SET is_hidden = TRUE
       WHERE id = NEW.target_id;
    ELSIF NEW.target_type = 'review'::report_target_type THEN
      UPDATE public.reviews
         SET is_hidden = TRUE
       WHERE id = NEW.target_id;

    -- RAMA NUEVA. Publicacion de muro o comentario, sin distinguir.
    ELSIF NEW.target_type = 'community_post'::report_target_type THEN
      UPDATE public.community_posts
         SET is_hidden = TRUE
       WHERE id = NEW.target_id;
    END IF;

    -- 'user' y 'message' siguen fuera a proposito: accion manual del admin,
    -- porque ahi el riesgo de abuso pesa mas que el beneficio.
  END IF;

  RETURN NEW;
END;
$function$;

COMMENT ON FUNCTION public.auto_hide_on_threshold() IS
  'Trigger AFTER INSERT sobre reports (trg_reports_auto_hide). Oculta el objetivo al acumular 3 reportes activos. Cubre listing, review y community_post; user y message quedan fuera a proposito. child_safety sale por la puerta de handle_child_safety_report.';

NOTIFY pgrst, 'reload schema';

COMMIT;
