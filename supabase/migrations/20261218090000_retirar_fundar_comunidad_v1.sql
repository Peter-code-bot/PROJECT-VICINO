-- Retira la firma vieja de fundar comunidades:
--   public.fundar_comunidad(text, double precision, double precision, text)
--
-- POR QUE. Desde 20261014054500_comunidades_categorias_foto la web funda con
-- fundar_comunidad_v2, que exige una categoria valida y guarda la privacidad
-- en la misma transaccion. La de cuatro argumentos se dejo viva "durante el
-- despliegue del frontend" y sigue concedida a authenticated: cualquiera con
-- sesion puede llamarla por la API y fundar una comunidad SIN elegir categoria
-- (cae en 'otros' por el DEFAULT de la columna) y sin pasar por el formulario.
-- La web ya no la llama en ningun sitio (solo fundar_comunidad_v2).
--
-- QUE HACE. Solo quita el permiso de ejecutarla a PUBLIC, anon y
-- authenticated. La funcion NO se borra: asi la vuelta atras es un GRANT y no
-- hay que reescribir su cuerpo, y los tipos generados no cambian. Una llamada
-- desde la API responde 42501 (permission denied).
--
-- COMO SE APLICA. Con scripts/apply-migration.mjs, que envuelve el archivo y
-- su fila del ledger en una sola transaccion (aqui no hay BEGIN ni COMMIT).
-- Es idempotente: REVOKE de un permiso que ya no esta no falla.
-- Reversion: docs/rollback/20261218090000_retirar_fundar_comunidad_v1_rollback.sql.
-- ===========================================================================

SET LOCAL lock_timeout = '5s';

DO $preflight$
BEGIN
  IF to_regprocedure('public.fundar_comunidad(text, double precision, double precision, text)') IS NULL THEN
    RAISE EXCEPTION 'No existe la firma vieja de fundar_comunidad: nada que retirar.';
  END IF;
  IF to_regprocedure('public.fundar_comunidad_v2(text, double precision, double precision, text, text, boolean, uuid)') IS NULL THEN
    RAISE EXCEPTION 'Falta fundar_comunidad_v2 (20261014054500): sin ella nadie podria fundar comunidades.';
  END IF;
END;
$preflight$;

REVOKE EXECUTE ON FUNCTION public.fundar_comunidad(text, double precision, double precision, text)
  FROM PUBLIC, anon, authenticated;

COMMENT ON FUNCTION public.fundar_comunidad(text, double precision, double precision, text) IS
  'RETIRADA el 18-dic-2026 (20261218090000): sin EXECUTE para PUBLIC, anon ni authenticated. La web funda con fundar_comunidad_v2, que exige categoria. Se conserva solo para poder volver atras con un GRANT.';

DO $verify$
BEGIN
  IF has_function_privilege('authenticated', 'public.fundar_comunidad(text, double precision, double precision, text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'authenticated sigue pudiendo ejecutar fundar_comunidad (v1).';
  END IF;
  IF has_function_privilege('anon', 'public.fundar_comunidad(text, double precision, double precision, text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon sigue pudiendo ejecutar fundar_comunidad (v1).';
  END IF;
  IF NOT has_function_privilege('authenticated', 'public.fundar_comunidad_v2(text, double precision, double precision, text, text, boolean, uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'authenticated perdio fundar_comunidad_v2: nadie podria fundar comunidades.';
  END IF;
END;
$verify$;

NOTIFY pgrst, 'reload schema';
