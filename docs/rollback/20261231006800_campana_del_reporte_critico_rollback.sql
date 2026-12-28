-- Reversión de 20261231006800_campana_del_reporte_critico.sql.
--
-- Un reporte que entra a la cola crítica vuelve a avisar solo por correo. Los avisos que ya están en la campana se quedan: siguen
-- abriendo la cola.
--
-- Orden con la web: ninguno.
-- Se corre a mano como postgres, entera: el BEGIN y el COMMIT la hacen una sola transacción. Se puede correr dos veces.

BEGIN;

SET LOCAL lock_timeout = '5s';

-- Si la función cambió después, aquí se perdería ese cambio. Ya no está si esto se corre otra vez.
DO $antes$
DECLARE
  v_md5 text := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
                  WHERE p.oid = to_regprocedure('vicino_guard.avisa_reporte_critico()'));
BEGIN
  IF v_md5 IS NOT NULL AND v_md5 <> '808127712958fb6a09fae5b1673a198a' THEN
    RAISE EXCEPTION 'El cuerpo vivo de vicino_guard.avisa_reporte_critico() no es el que dejó la migración (md5 %). No se revierte nada.', v_md5;
  END IF;
END
$antes$;

DROP TRIGGER IF EXISTS trg_critical_reports_avisa_en_campana ON public.critical_reports;
DROP FUNCTION IF EXISTS vicino_guard.avisa_reporte_critico();

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231006800';

COMMIT;
