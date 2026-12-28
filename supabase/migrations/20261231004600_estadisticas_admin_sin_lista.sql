-- El reporte semanal de administracion se cuenta en la base y ya no arma la lista de publicaciones.
--
-- La pagina de estadisticas del equipo solo ensena totales. La lista pasaba por el mismo camino que la de cada vendedor, que se
-- detiene en 500 publicaciones y marca el reporte entero como parcial. Ahora la de administracion sale vacia, y su estado
-- depende solo de la cobertura y de la privacidad. El reporte de cada vendedor no cambia.
--
-- Cambian dos lineas de metricas_privadas.construir(uuid,integer), con la misma firma y los mismos permisos. Ninguna fila
-- cambia al aplicarla: un reporte de administracion que ya se cerro se queda como esta hasta la semana siguiente.
--
-- ORDEN CON LA WEB: ninguno. La web acepta la lista vacia y no la pinta en administracion.
-- Va despues de 20261223234500.
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede aplicar dos veces.
-- Reversion: docs/rollback/20261231004600_estadisticas_admin_sin_lista_rollback.sql. Va antes que la de 20261223234500.
-- Prueba: scripts/test-metricas-sql.mjs.

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v_md5 TEXT := (SELECT md5(regexp_replace(p.prosrc, '\s+', '', 'g')) FROM pg_catalog.pg_proc p
                  WHERE p.oid = to_regprocedure('metricas_privadas.construir(uuid,integer)'));
BEGIN
  IF v_md5 IS NULL OR v_md5 NOT IN ('18d12a0117c6b33370f5cd64058ac238', '50a1963e2a6052ed212e41e5b471889f') THEN
    RAISE EXCEPTION 'estadisticas: el cuerpo vivo de construir no es el revisado (md5 %). No se aplica nada.', coalesce(v_md5, 'no esta');
  END IF;
END
$freno$;

-- Repetirlo no hace nada: las lineas de antes ya no estan.
DO $cambio$
BEGIN
  EXECUTE replace(replace(pg_get_functiondef('metricas_privadas.construir(uuid,integer)'::regprocedure),
    'FROM public.products_services WHERE (p_vendedor IS NULL OR creador_id=p_vendedor);',
    'FROM public.products_services WHERE creador_id=p_vendedor; -- Administracion no lista publicaciones: solo totales.'),
    'FROM public.products_services p WHERE (p_vendedor IS NULL OR p.creador_id=p_vendedor)),',
    'FROM public.products_services p WHERE p.creador_id=p_vendedor),');
END
$cambio$;

-- Lo que tiene que quedar. Si algo no cuadra, no se aplica nada.
DO $verify$
DECLARE
  v_rol TEXT;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                  WHERE p.oid = to_regprocedure('metricas_privadas.construir(uuid,integer)') AND p.prosecdef
                    AND md5(regexp_replace(p.prosrc, '\s+', '', 'g')) = '50a1963e2a6052ed212e41e5b471889f' AND p.proconfig @> ARRAY['search_path=""']) THEN
    RAISE EXCEPTION 'estadisticas: construir no quedo como se esperaba';
  END IF;
  FOREACH v_rol IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF has_function_privilege(v_rol, 'metricas_privadas.construir(uuid,integer)', 'EXECUTE') THEN
      RAISE EXCEPTION 'estadisticas: permisos inesperados para %', v_rol;
    END IF;
  END LOOP;
END
$verify$;
