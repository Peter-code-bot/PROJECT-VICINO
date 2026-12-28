-- Reversión de 20261231003900_aviso_al_quitar_un_servicio_con_citas.sql.
--
-- Al quitar una publicación con citas por venir, quien agendó deja de recibir el aviso. Las citas y los avisos que ya salieron se
-- quedan como están. Con la web no hay orden: no llama a nada de esto.
--
-- Se corre a mano como postgres, entera: el BEGIN y el COMMIT la hacen una sola transacción. Se puede correr dos veces.

BEGIN;

SET LOCAL lock_timeout = '5s';

-- Si cambió después, aquí se perdería ese cambio.
DO $antes$
DECLARE
  v_md5 TEXT := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
                  WHERE p.oid = to_regprocedure('public.avisar_citas_de_publicacion_quitada()'));
BEGIN
  IF v_md5 IS NOT NULL AND v_md5 <> 'f387bf6b400505b9df0a2245314ad6f8' THEN
    RAISE EXCEPTION 'avisar_citas_de_publicacion_quitada no es la que dejó la migración (md5 %). No se revierte nada.', v_md5;
  END IF;
END
$antes$;

DROP TRIGGER IF EXISTS avisar_citas_de_publicacion_quitada_trg ON public.products_services;
DROP FUNCTION IF EXISTS public.avisar_citas_de_publicacion_quitada();

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231003900';

COMMIT;
