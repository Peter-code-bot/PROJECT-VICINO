-- Con sesión, una verificación de identidad se decide con aprobar_verificacion_con_fotos y
-- rechazar_verificacion_con_fotos (20261226000200).
--
-- approve_verification_atomic y reject_verification_atomic quedan para esas dos, que las llaman por dentro: se retira el
-- permiso de ejecutarlas de authenticated. Ningún cuerpo cambia.
--
-- SE APLICA DESPUÉS DE PUBLICAR LA WEB QUE USA LAS NUEVAS, y no antes: la web anterior llama a las otras dos.
-- Sin BEGIN/COMMIT: la transacción la pone quien la aplica. Se puede repetir.
-- Reversión: docs/rollback/20261226000300_decidir_verificacion_permisos_rollback.sql.
-- Prueba: scripts/test-decidir-verificacion-con-fotos-sql.ts.

SET LOCAL lock_timeout = '5s';

DO $freno$
BEGIN
  IF to_regprocedure('public.aprobar_verificacion_con_fotos(uuid,uuid,jsonb)') IS NULL
     OR to_regprocedure('public.rechazar_verificacion_con_fotos(uuid,text,jsonb)') IS NULL THEN
    RAISE EXCEPTION 'verificaciones: falta 20261226000200. No se aplica nada.';
  END IF;
END
$freno$;

REVOKE EXECUTE ON FUNCTION public.approve_verification_atomic(uuid, uuid), public.reject_verification_atomic(uuid, text)
  FROM PUBLIC, anon, authenticated;

DO $verifica$
BEGIN
  IF has_function_privilege('authenticated', 'public.approve_verification_atomic(uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.reject_verification_atomic(uuid,text)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.aprobar_verificacion_con_fotos(uuid,uuid,jsonb)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.rechazar_verificacion_con_fotos(uuid,text,jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'verificaciones: los permisos no quedaron como deben';
  END IF;
END
$verifica$;
