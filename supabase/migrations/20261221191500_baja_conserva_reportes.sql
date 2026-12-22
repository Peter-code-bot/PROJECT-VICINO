-- La baja de una cuenta conserva los reportes que mando, sin la persona.
--
-- PROBLEMA. reports.reporter_id nacio con ON DELETE CASCADE hacia auth.users
-- (20260429120000): borrar la cuenta borraba sus reportes. Un reporte de
-- seguridad infantil tiene ademas su fila en critical_reports, que no se puede
-- borrar a proposito (20260429120004, y los terminos prometen conservar esa
-- evidencia). Asi que la cascada chocaba con ese candado y la baja quedaba a
-- medias: delete_user_data ya habia borrado los datos y la cuenta de Auth
-- seguia viva.
--
-- QUE CAMBIA.
--   1. reports.reporter_id admite NULL y su llave pasa a ON DELETE SET NULL,
--      como ya hacia reviewed_by. Al borrar la cuenta, el reporte se queda
--      igual (objetivo, motivo, texto, estado) y pierde a la persona.
--   2. auto_hide_on_threshold cuenta solo reportes con persona. Antes, una
--      cuenta borrada dejaba de sumar para el umbral de 3 porque su reporte
--      desaparecia. Ahora el reporte se queda, y sin esta condicion el umbral
--      dejaria de contar personas con cuenta.
--
-- QUE NO CAMBIA, y por que sigue bien con reporter_id en NULL.
--   * critical_reports y sus disparadores: siguen sin poderse borrar.
--   * users_see_own_reports (auth.uid() = reporter_id): con NULL la condicion
--     no es verdadera para nadie, tampoco para un token vivo de la cuenta ya
--     borrada. Lo ven admin y moderador, como cualquier otro.
--   * users_can_create_reports (WITH CHECK auth.uid() = reporter_id): nadie
--     puede mandar un reporte sin persona ni a nombre de otra.
--   * reports_reporter_target_unique: para UNIQUE dos NULL son distintos, asi
--     que dos cuentas borradas que reportaron lo mismo no chocan, y a quien
--     tiene cuenta le sigue impidiendo reportar dos veces lo mismo.
--   * reports_no_self_user_target: un CHECK con NULL se da por bueno, y quien
--     se reporta a si mismo ya no entraba.
--   * Permisos de reports: los lleva 20261221190500, no esta.
--   * Ninguna fila cambia al aplicarla.
--
-- COMO SE APLICA. Con scripts/apply-migration.mjs, que envuelve el archivo y su
-- fila del ledger en una sola transaccion (aqui no hay BEGIN ni COMMIT). La
-- llave toma un candado corto sobre auth.users: con lock_timeout, si alguien lo
-- tiene ocupado la migracion falla y se repite, en vez de hacer cola delante de
-- los inicios de sesion. Es idempotente.
-- Reversion: docs/rollback/20261221191500_baja_conserva_reportes_rollback.sql.
-- Prueba: scripts/test-baja-conserva-reportes-sql.ts.

SET LOCAL lock_timeout = '5s';

-- El cuerpo de auto_hide_on_threshold se reescribe entero mas abajo: si en esta
-- base no es ninguno de los dos que se conocen (el de 20260912220000 o el de
-- esta migracion), alguien lo cambio y pisarlo perderia ese cambio.
DO $preflight$
DECLARE
  v_cuerpo text;
BEGIN
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_cuerpo
    FROM pg_proc p
   WHERE p.oid = to_regprocedure('public.auto_hide_on_threshold()');
  IF v_cuerpo IS NULL THEN
    RAISE EXCEPTION 'No existe public.auto_hide_on_threshold()';
  END IF;
  IF v_cuerpo NOT IN ('d68dcec598d7ae99ebea1f93f25d39c8', 'c0561f98a3610ac3ce139ce2ed1194f0') THEN
    RAISE EXCEPTION 'auto_hide_on_threshold no es la conocida (md5 %): hay que rehacer esta migracion sobre su cuerpo vivo', v_cuerpo;
  END IF;
END
$preflight$;

-- ---------------------------------------------------------------------------
-- 1. El reporte sobrevive a la persona
-- ---------------------------------------------------------------------------
ALTER TABLE public.reports ALTER COLUMN reporter_id DROP NOT NULL;

ALTER TABLE public.reports DROP CONSTRAINT IF EXISTS reports_reporter_id_fkey;
ALTER TABLE public.reports
  ADD CONSTRAINT reports_reporter_id_fkey
  FOREIGN KEY (reporter_id) REFERENCES auth.users(id) ON DELETE SET NULL;

COMMENT ON COLUMN public.reports.reporter_id IS
  'Quien reporto. NULL: esa persona borro su cuenta; el reporte se conserva sin ella (20261221191500).';

-- ---------------------------------------------------------------------------
-- 2. El umbral cuenta personas con cuenta
--
-- Cuerpo de 20260912220000, identico, mas la condicion reporter_id IS NOT NULL.
-- ---------------------------------------------------------------------------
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

  -- Sin los reportes de cuentas ya borradas (reporter_id NULL): se conservan
  -- para revisarlos, pero no suman para ocultar sin que nadie lo revise.
  SELECT COUNT(*) INTO cnt
    FROM public.reports
   WHERE target_type = NEW.target_type
     AND target_id = NEW.target_id
     AND reporter_id IS NOT NULL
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
  'Trigger AFTER INSERT sobre reports (trg_reports_auto_hide). Oculta el objetivo al acumular 3 reportes activos de personas con cuenta. Cubre listing, review y community_post; user y message quedan fuera a proposito. child_safety sale por la puerta de handle_child_safety_report.';

-- ---------------------------------------------------------------------------
-- 3. Comprobar que quedo como se queria; si no, se deshace todo.
-- ---------------------------------------------------------------------------
DO $verify$
DECLARE
  v_def text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO v_def FROM pg_constraint
   WHERE conrelid = 'public.reports'::regclass AND conname = 'reports_reporter_id_fkey';
  IF v_def IS DISTINCT FROM 'FOREIGN KEY (reporter_id) REFERENCES auth.users(id) ON DELETE SET NULL' THEN
    RAISE EXCEPTION 'reports_reporter_id_fkey quedo como: %', v_def;
  END IF;
  -- Otra llave de reports hacia auth.users que borre en cascada, o que impida
  -- borrar la cuenta, dejaria el mismo problema con otro nombre.
  IF EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.reports'::regclass AND contype = 'f'
       AND confrelid = 'auth.users'::regclass AND confdeltype <> 'n'
  ) THEN
    RAISE EXCEPTION 'reports conserva otra llave hacia auth.users que no es ON DELETE SET NULL';
  END IF;
  IF (SELECT attnotnull FROM pg_attribute
       WHERE attrelid = 'public.reports'::regclass AND attname = 'reporter_id') THEN
    RAISE EXCEPTION 'reports.reporter_id sigue siendo NOT NULL: borrar la cuenta fallaria';
  END IF;

  IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc
       WHERE oid = 'public.auto_hide_on_threshold()'::regprocedure) <> 'c0561f98a3610ac3ce139ce2ed1194f0' THEN
    RAISE EXCEPTION 'auto_hide_on_threshold no quedo con el cuerpo de esta migracion';
  END IF;

  -- Lo que no se debia tocar.
  IF (SELECT count(*) FROM pg_trigger
       WHERE NOT tgisinternal AND tgenabled = 'O'
         AND ((tgrelid = 'public.reports'::regclass AND tgname IN ('trg_reports_auto_hide', 'trg_reports_child_safety'))
           OR (tgrelid = 'public.critical_reports'::regclass AND tgname IN ('trg_critical_reports_no_delete', 'trg_critical_reports_immutable')))) <> 4 THEN
    RAISE EXCEPTION 'falta, o esta apagado, alguno de los disparadores de reports o critical_reports';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.reports'::regclass) THEN
    RAISE EXCEPTION 'reports esta sin RLS';
  END IF;
END
$verify$;

NOTIFY pgrst, 'reload schema';
