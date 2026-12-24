-- Reversión de 20261226000200_decidir_verificacion_con_fotos.sql.
-- Antes hay que publicar una web que no use estas funciones y deshacer, en este orden, 20261228000600 y 20261226000300.
-- No toca ninguna verificación ni la bitácora. Se puede correr dos veces.

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $freno$
BEGIN
  IF NOT has_function_privilege('authenticated', 'public.approve_verification_atomic(uuid,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.reject_verification_atomic(uuid,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'verificaciones: deshaz antes 20261226000300. No se quita nada.';
  END IF;
END
$freno$;

DROP FUNCTION IF EXISTS public.aprobar_verificacion_con_fotos(uuid, uuid, jsonb);
DROP FUNCTION IF EXISTS public.rechazar_verificacion_con_fotos(uuid, text, jsonb);
DROP FUNCTION IF EXISTS vicino_guard.verificacion_con_estas_fotos(uuid, jsonb);
DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261226000200';

NOTIFY pgrst, 'reload schema';

COMMIT;
