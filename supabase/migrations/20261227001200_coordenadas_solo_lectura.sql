-- Los sistemas de coordenadas de PostGIS solo los escribe la base.
--
-- public.spatial_ref_sys viene con la extensión y es de supabase_admin. PostGIS la lee en cada cálculo de distancia y
-- VICINO nunca la escribe. Los permisos de esa tabla los da su dueño y no se pueden quitar desde aquí
-- (20260826100000); un disparador sí se puede poner: con él, cualquier escritura que no venga de postgres o de
-- supabase_admin contesta 42501. Leer no cambia.
--
-- Siguen escribiendo vicino_guard.restore_spatial_ref_sys, que corre como postgres (20260826110000), y supabase_admin al
-- actualizar la extensión.
--
-- No depende de la web. Sin BEGIN/COMMIT: la transacción la pone quien la aplica. Se puede repetir.
-- Reversión: docs/rollback/20261227001200_coordenadas_solo_lectura_rollback.sql.
-- Prueba: scripts/test-coordenadas-solo-lectura-sql.ts.

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION vicino_guard.coordenadas_solo_lectura()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  IF current_user NOT IN ('postgres', 'supabase_admin') THEN
    RAISE EXCEPTION 'Los sistemas de coordenadas son de solo lectura' USING ERRCODE = '42501';
  END IF;
  RETURN NULL;
END;
$function$;

COMMENT ON FUNCTION vicino_guard.coordenadas_solo_lectura() IS
  'Disparador de public.spatial_ref_sys: solo postgres y supabase_admin la escriben.';

REVOKE ALL ON FUNCTION vicino_guard.coordenadas_solo_lectura() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE TRIGGER coordenadas_solo_lectura
  BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.spatial_ref_sys
  FOR EACH STATEMENT EXECUTE FUNCTION vicino_guard.coordenadas_solo_lectura();

DO $verifica$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger t
     WHERE t.tgrelid = 'public.spatial_ref_sys'::regclass AND t.tgname = 'coordenadas_solo_lectura'
       AND t.tgenabled = 'O' AND t.tgfoid = 'vicino_guard.coordenadas_solo_lectura()'::regprocedure
  ) THEN
    RAISE EXCEPTION 'spatial_ref_sys: el disparador no quedó como debe';
  END IF;
END
$verifica$;
