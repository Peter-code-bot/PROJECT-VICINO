-- Cuantos reportes guarda una cuenta por hora: 10 y, aparte, 60 de seguridad infantil.
--
-- Cada grupo lleva su cuenta: uno no gasta el cupo del otro. Sesenta por hora es uno por
-- minuto: no detiene a una persona. Al pasarse, la base contesta lo mismo que con los demas
-- (PT429) y /api/reports ya lo sabe decir, asi que no hay orden con la app.
--
-- Que NO cambia: los 10 por hora de los demas motivos; cuando se oculta algo y cuantos
-- correos salen; los permisos, ni ninguna fila. Lo que escribe el servidor sin sesion sigue
-- sin pasar por estos topes.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261222230000_reportes_ritmo_por_motivo_rollback.sql
-- Prueba: scripts/test-reportes-ritmo-por-motivo-sql.ts

-- La funcion que cambia es la conocida. md5 del cuerpo sin retornos de carro: el de
-- 20261222160000 y el de este archivo.
DO $preflight$
DECLARE
  v_cuerpo text;
BEGIN
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_cuerpo
    FROM pg_proc p
   WHERE p.oid = to_regprocedure('vicino_guard.reporte_con_ritmo()');
  IF v_cuerpo IS NULL
     OR v_cuerpo NOT IN ('708a654c9f02cb41b9e9117d4cc0754b', '6c90ec3f5736c8113a63e4ac6abc0622') THEN
    RAISE EXCEPTION 'vicino_guard.reporte_con_ritmo() no es la conocida (%): parte de su cuerpo vivo y rehaz esta migracion',
      coalesce(v_cuerpo, 'no existe');
  END IF;
END
$preflight$;

CREATE OR REPLACE FUNCTION vicino_guard.reporte_con_ritmo()
 RETURNS trigger
 LANGUAGE plpgsql
 VOLATILE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_infantil boolean := NEW.reason = 'child_safety'::public.report_reason;
  v_por_hora integer := CASE WHEN v_infantil THEN 60 ELSE 10 END;
  v_cuantos integer;
BEGIN
  -- A nombre de otra persona lo rechaza la politica de reports, que se evalua
  -- despues: aqui ni se toma su llave ni se dice cuantos lleva.
  IF NEW.reporter_id IS DISTINCT FROM auth.uid() THEN
    RETURN NEW;
  END IF;

  -- Hasta el final de la transaccion: los disparadores que ocultan contenido y
  -- mandan el correo corren con la llave tomada.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('reports:ritmo:' || NEW.reporter_id::text, 0));

  -- Los de seguridad infantil y los demas se cuentan por separado.
  SELECT count(*) INTO v_cuantos
    FROM public.reports r
   WHERE r.reporter_id = NEW.reporter_id
     AND (r.reason = 'child_safety'::public.report_reason) = v_infantil
     AND r.created_at > pg_catalog.now() - interval '1 hour';

  IF v_cuantos >= v_por_hora THEN
    -- PostgREST convierte PT429 en un 429, y /api/reports muestra este texto.
    RAISE EXCEPTION 'Has enviado demasiados reportes. Espera un momento e intenta de nuevo.'
      USING ERRCODE = 'PT429';
  END IF;

  RETURN NEW;
END;
$function$;

COMMENT ON FUNCTION vicino_guard.reporte_con_ritmo() IS
  'Disparador BEFORE INSERT de reports. Una cuenta guarda por hora hasta 10 reportes y, aparte, hasta 60 de child_safety (PT429). Los de una misma cuenta se guardan uno detras de otro.';

DO $verify$
BEGIN
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p
       WHERE p.oid = to_regprocedure('vicino_guard.reporte_con_ritmo()'))
     IS DISTINCT FROM '6c90ec3f5736c8113a63e4ac6abc0622' THEN
    RAISE EXCEPTION 'vicino_guard.reporte_con_ritmo() no quedo como se esperaba';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger t
     WHERE t.tgrelid = 'public.reports'::regclass
       AND t.tgfoid = 'vicino_guard.reporte_con_ritmo()'::regprocedure
       AND t.tgenabled = 'O') THEN
    RAISE EXCEPTION 'reports no tiene encendido el disparador que cuenta los reportes';
  END IF;
END
$verify$;
