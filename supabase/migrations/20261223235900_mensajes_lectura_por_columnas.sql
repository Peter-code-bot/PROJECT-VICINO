-- La app lee messages por columnas: todas las de hoy, menos metricas_contexto_id.
--
-- Esa columna es interna: la usan las funciones de métricas, que corren con los permisos de su dueño, y
-- ninguna pantalla la pide. messages ya se escribe por columnas desde 20261206200000; ahora también se lee así.
--
-- QUÉ CAMBIA PARA QUIEN PROGRAMA
--   - select('*') sobre messages contesta 42501. Hay que nombrar las columnas, como ya hace toda la web.
--   - Una columna nueva que la app lea necesita su permiso en la misma migración que la crea:
--     GRANT SELECT (columna) ON public.messages TO authenticated;
--   scripts/test-chat-bloqueo-y-permisos-sql.ts vigila las dos cosas.
--
-- QUÉ NO CAMBIA: quién ve qué mensajes, escribir, ni el tiempo real, que manda a cada quien solo las columnas
-- que puede leer. Las funciones SECURITY DEFINER, las tareas programadas y service_role leen todo, como antes.
--
-- Requiere 20261202120000. Se puede repetir. Sin BEGIN/COMMIT: la transacción la pone quien la aplica.
-- Reversión: docs/rollback/20261223235900_mensajes_lectura_por_columnas_rollback.sql.

SET LOCAL lock_timeout = '5s';

DO $lectura$
DECLARE
  columnas text;
BEGIN
  -- La lista sale de la base y no de aquí: así no se pierde una columna que el repo no conozca.
  SELECT string_agg(format('%I', c.column_name), ', ' ORDER BY c.ordinal_position) INTO columnas
  FROM information_schema.columns c
  WHERE c.table_schema = 'public' AND c.table_name = 'messages'
    AND c.column_name <> 'metricas_contexto_id'
    AND has_column_privilege('authenticated', 'public.messages', c.column_name, 'SELECT');
  IF columnas IS NULL THEN
    RAISE EXCEPTION 'authenticated no lee ninguna columna de messages: no es lo esperado';
  END IF;

  -- El permiso de tabla vale para todas las columnas: mientras exista, el de cada una no cuenta.
  REVOKE SELECT ON public.messages FROM authenticated;
  EXECUTE format('GRANT SELECT (%s) ON public.messages TO authenticated', columnas);

  IF has_column_privilege('authenticated', 'public.messages', 'metricas_contexto_id', 'SELECT') THEN
    RAISE EXCEPTION 'authenticated sigue leyendo metricas_contexto_id: el permiso le llega por otro lado';
  END IF;
END;
$lectura$;
