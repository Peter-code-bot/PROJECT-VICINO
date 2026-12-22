-- El alta, los intereses y los avisos se leen con public.mi_perfil(), ya no de la tabla profiles.
--
-- Son datos que solo usa la propia persona, y desde 20261225000000 la web los pide a la función. La tabla deja de
-- darlos a la app; lo demás de profiles se lee como antes.
--
-- QUÉ CAMBIA PARA QUIEN PROGRAMA
--   - Pedir una de estas columnas con from('profiles') contesta 42501. Se piden con rpc('mi_perfil').select('…').
--   - Una columna nueva que solo use la propia persona va en mi_perfil(), sin GRANT SELECT en la tabla.
--   scripts/test-mi-perfil-sql.ts vigila que la web no las pida a la tabla.
--
-- QUÉ NO CAMBIA: guardar, que ya pasaba por funciones, ni lo que leen las funciones SECURITY DEFINER, las tareas
-- programadas y service_role.
--
-- SE APLICA CON LA WEB QUE LLAMA A mi_perfil YA PUBLICADA: la anterior lee estas columnas de la tabla.
-- Se puede repetir. Sin BEGIN/COMMIT: la transacción la pone quien la aplica.
-- Reversión: docs/rollback/20261225000100_alta_y_avisos_por_mi_perfil_rollback.sql.
-- Prueba: scripts/test-alta-y-avisos-por-mi-perfil-sql.ts.

SET LOCAL lock_timeout = '5s';

REVOKE SELECT (intereses, notification_preferences, has_seen_onboarding, alta_vendedor_paso, onboarding_camino,
  onboarding_paso, onboarding_revision) ON public.profiles FROM authenticated;

DO $verifica$
DECLARE
  c_columnas CONSTANT text[] := ARRAY['intereses', 'notification_preferences', 'has_seen_onboarding', 'alta_vendedor_paso',
    'onboarding_camino', 'onboarding_paso', 'onboarding_revision'];
  v_usos text;
  v_quedan text;
BEGIN
  IF to_regprocedure('public.mi_perfil()') IS NULL THEN
    RAISE EXCEPTION 'falta public.mi_perfil(): antes van 20261225000000 y la web que la llama';
  END IF;

  -- Una política lee con los permisos de quien consulta: si usara una de estas columnas, su tabla dejaría de abrir.
  -- Una vista se rompería igual, o las seguiría dando por su cuenta.
  SELECT string_agg(DISTINCT pg_catalog.pg_describe_object(d.classid, d.objid, 0), ', ') INTO v_usos
  FROM pg_catalog.pg_depend d
  JOIN pg_catalog.pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
  WHERE d.refclassid = 'pg_catalog.pg_class'::regclass AND d.refobjid = 'public.profiles'::regclass
    AND d.classid IN ('pg_catalog.pg_policy'::regclass, 'pg_catalog.pg_rewrite'::regclass)
    AND a.attname = ANY (c_columnas);
  IF v_usos IS NOT NULL THEN
    RAISE EXCEPTION 'todavía usan estas columnas: %', v_usos;
  END IF;

  SELECT string_agg(format('%s lee %s', r.rol, a.attname), ', ' ORDER BY r.rol, a.attnum) INTO v_quedan
  FROM pg_catalog.pg_attribute a CROSS JOIN (VALUES ('anon'), ('authenticated')) r(rol)
  WHERE a.attrelid = 'public.profiles'::regclass AND a.attname = ANY (c_columnas)
    AND has_column_privilege(r.rol, a.attrelid, a.attnum, 'SELECT');
  IF v_quedan IS NOT NULL THEN
    RAISE EXCEPTION 'el permiso les llega por otro lado: %', v_quedan;
  END IF;
END
$verifica$;
