-- Reversion de 20261222230000_reportes_ritmo_por_motivo.sql
--
-- Devuelve vicino_guard.reporte_con_ritmo al cuerpo de 20261222160000 y borra la version del
-- ledger. No toca ningun reporte ni pide revertir la app.
--
-- Se corre a mano como postgres, entera. Se puede correr dos veces.

BEGIN;

DO $freno$
DECLARE
  v_cuerpo text;
BEGIN
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_cuerpo
    FROM pg_proc p
   WHERE p.oid = to_regprocedure('vicino_guard.reporte_con_ritmo()');
  IF v_cuerpo IS NULL
     OR v_cuerpo NOT IN ('6c90ec3f5736c8113a63e4ac6abc0622', '708a654c9f02cb41b9e9117d4cc0754b') THEN
    RAISE EXCEPTION 'vicino_guard.reporte_con_ritmo() cambio despues de esta migracion (%): revierte antes lo posterior',
      coalesce(v_cuerpo, 'no existe');
  END IF;
END
$freno$;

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

  -- Hasta el final de la transaccion: los disparadores que ocultan contenido y
  -- mandan el correo corren con la llave tomada.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('reports:ritmo:' || NEW.reporter_id::text, 0));

  -- Uno de seguridad infantil no se pierde por este tope, ni lo gasta.
  IF NEW.reason = 'child_safety'::public.report_reason THEN
    RETURN NEW;
  END IF;

  SELECT count(*) INTO v_cuantos
    FROM public.reports r
   WHERE r.reporter_id = NEW.reporter_id
     AND r.reason <> 'child_safety'::public.report_reason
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
  'Disparador BEFORE INSERT de reports. Una cuenta guarda hasta 10 reportes por hora (PT429); los de child_safety no tienen tope ni cuentan. Los de una misma cuenta se guardan uno detras de otro.';

DELETE FROM supabase_migrations.schema_migrations
 WHERE version = '20261222230000';

COMMIT;
