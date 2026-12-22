-- Reportes: un tope por hora y por cuenta, y el aviso a la autoridad anotado.
--
-- Dos cosas que ya hace la app y que desde aqui garantiza la base:
--
--   1. Una cuenta guarda hasta 10 reportes por hora, el tope de /api/reports.
--      Los de una misma cuenta se guardan uno detras de otro: asi este tope y el
--      de seguridad infantil (3 ocultados al dia por cuenta) cuentan todos los
--      que llegan juntos. Pasado el tope responde 429.
--   2. El aviso a la autoridad de un reporte critico y su fila de audit_log van
--      en la misma transaccion: se guardan los dos o ninguno. Corregir la nota
--      de un aviso ya registrado tambien se anota; su folio y su fecha no se
--      pueden cambiar (20260429120004).
--
-- Que NO cambia: quien puede reportar y que, cuando se oculta algo, quien lee o
-- registra un aviso, los permisos, las politicas ni ninguna fila. El tope mira
-- la sesion de quien reporta: lo que escriba el servidor sin sesion no pasa por
-- el.
--
-- Orden con la app: esta migracion va antes. La app anterior tambien anota el
-- aviso, asi que hasta publicar la nueva sale dos veces en la bitacora; en el
-- orden contrario no saldria ninguna.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica.
-- Reversion: docs/rollback/20261221220500_reportes_ritmo_y_aviso_anotado_rollback.sql
-- Prueba: scripts/test-reportes-ritmo-y-aviso-sql.ts
-- Idempotente.

SET LOCAL lock_timeout = '5s';

-- El tope cuenta por created_at: tiene que ponerla la base.
DO $preflight$
BEGIN
  IF has_column_privilege('authenticated', 'public.reports', 'created_at', 'INSERT')
     OR has_column_privilege('anon', 'public.reports', 'created_at', 'INSERT') THEN
    RAISE EXCEPTION 'la fecha de un reporte todavia la puede mandar la sesion: falta aplicar 20261221190500_reports_columnas_del_cliente';
  END IF;
END
$preflight$;

-- ---------------------------------------------------------------------------
-- 1. Diez reportes por hora y por cuenta
-- ---------------------------------------------------------------------------
-- VOLATILE a proposito: cada consulta toma una foto nueva, asi que el conteo de
-- despues de la llave ve el reporte que otra peticion acaba de guardar, y en un
-- envio de varias filas ve las anteriores.
CREATE OR REPLACE FUNCTION vicino_guard.reporte_con_ritmo()
 RETURNS trigger
 LANGUAGE plpgsql
 VOLATILE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  c_por_hora CONSTANT integer := 10;
  v_cuantos integer;
BEGIN
  -- A nombre de otra persona lo rechaza la politica de reports, que se evalua
  -- despues: aqui ni se toma su llave ni se dice cuantos lleva.
  IF NEW.reporter_id IS DISTINCT FROM auth.uid() THEN
    RETURN NEW;
  END IF;

  -- Hasta el final de la transaccion: los disparadores que ocultan contenido
  -- corren con la llave tomada.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('reports:ritmo:' || NEW.reporter_id::text, 0));

  SELECT count(*) INTO v_cuantos
    FROM public.reports r
   WHERE r.reporter_id = NEW.reporter_id
     AND r.created_at > pg_catalog.now() - interval '1 hour';

  IF v_cuantos >= c_por_hora THEN
    -- PostgREST convierte PT429 en un 429, y /api/reports muestra este texto.
    RAISE EXCEPTION 'Has enviado demasiados reportes. Espera un momento e intenta de nuevo.'
      USING ERRCODE = 'PT429';
  END IF;

  RETURN NEW;
END;
$function$;

COMMENT ON FUNCTION vicino_guard.reporte_con_ritmo() IS
  'Disparador BEFORE INSERT de reports. Una cuenta guarda hasta 10 reportes por hora (PT429) y los suyos se cuentan uno detras de otro.';

REVOKE ALL ON FUNCTION vicino_guard.reporte_con_ritmo() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE TRIGGER trg_reports_ritmo
  BEFORE INSERT ON public.reports
  FOR EACH ROW EXECUTE FUNCTION vicino_guard.reporte_con_ritmo();

-- ---------------------------------------------------------------------------
-- 2. El aviso a la autoridad deja su fila en la bitacora
-- ---------------------------------------------------------------------------
-- Las claves de metadata son las que ya escribia la app.
CREATE OR REPLACE FUNCTION vicino_guard.aviso_a_autoridad_se_anota()
 RETURNS trigger
 LANGUAGE plpgsql
 VOLATILE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  INSERT INTO public.audit_log (actor_id, action, target_type, target_id, metadata)
  VALUES (
    auth.uid(),
    'notify_authority',
    'critical_report',
    NEW.id::text,
    jsonb_build_object(
      'authority_reference', NEW.authority_notification_reference,
      'notes', NEW.notes,
      'notified_at', NEW.authority_notified_at
    )
  );
  RETURN NULL;
END;
$function$;

COMMENT ON FUNCTION vicino_guard.aviso_a_autoridad_se_anota() IS
  'Disparador AFTER UPDATE de critical_reports. Anota en audit_log (notify_authority) cada aviso a la autoridad, o cambio en su nota, en la misma transaccion.';

REVOKE ALL ON FUNCTION vicino_guard.aviso_a_autoridad_se_anota() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE TRIGGER trg_critical_reports_anota_aviso
  AFTER UPDATE ON public.critical_reports
  FOR EACH ROW
  WHEN (
    NEW.authority_notified_at IS NOT NULL
    AND (OLD.authority_notified_at, OLD.authority_notification_reference, OLD.notes)
        IS DISTINCT FROM
        (NEW.authority_notified_at, NEW.authority_notification_reference, NEW.notes)
  )
  EXECUTE FUNCTION vicino_guard.aviso_a_autoridad_se_anota();

-- ---------------------------------------------------------------------------
-- Comprobacion: si algo no cuadra, se deshace todo
-- ---------------------------------------------------------------------------
DO $verify$
DECLARE
  v record;
BEGIN
  FOR v IN
    SELECT * FROM (VALUES
      ('public.reports'::regclass, 'trg_reports_ritmo',
       'vicino_guard.reporte_con_ritmo()'::regprocedure),
      ('public.critical_reports'::regclass, 'trg_critical_reports_anota_aviso',
       'vicino_guard.aviso_a_autoridad_se_anota()'::regprocedure)
    ) AS t (tabla, disparador, funcion)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_trigger tg
       WHERE tg.tgrelid = v.tabla AND tg.tgname = v.disparador
         AND tg.tgfoid = v.funcion AND tg.tgenabled = 'O'
    ) THEN
      RAISE EXCEPTION 'falta el disparador % en %', v.disparador, v.tabla;
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM pg_proc p
       WHERE p.oid = v.funcion AND p.prosecdef AND p.provolatile = 'v'
    ) THEN
      RAISE EXCEPTION '% tiene que ser SECURITY DEFINER y VOLATILE', v.funcion;
    END IF;

    IF has_function_privilege('anon', v.funcion, 'EXECUTE')
       OR has_function_privilege('authenticated', v.funcion, 'EXECUTE') THEN
      RAISE EXCEPTION '% se puede llamar con una sesion', v.funcion;
    END IF;
  END LOOP;
END
$verify$;
