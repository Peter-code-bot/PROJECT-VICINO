-- Reversión de 20261231004600_estadisticas_admin_sin_lista.sql.
--
-- El reporte de administración vuelve a armar la lista de publicaciones, y con más de 500 vuelve a decir «parcial».
-- No toca filas. La web funciona igual.
--
-- Va antes que la de 20261223234500.
-- Se corre a mano como postgres, entera: el BEGIN y el COMMIT la hacen una sola transacción. Se puede correr dos veces.

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $antes$
DECLARE
  v_md5 TEXT := (SELECT md5(regexp_replace(p.prosrc, '\s+', '', 'g')) FROM pg_catalog.pg_proc p
                  WHERE p.oid = to_regprocedure('metricas_privadas.construir(uuid,integer)'));
BEGIN
  IF v_md5 IS NULL OR v_md5 NOT IN ('18d12a0117c6b33370f5cd64058ac238', '50a1963e2a6052ed212e41e5b471889f') THEN
    RAISE EXCEPTION 'El cuerpo vivo de construir no es el que dejó la migración (md5 %). No se revierte nada.', coalesce(v_md5, 'no está');
  END IF;
END
$antes$;

DO $cambio$
BEGIN
  EXECUTE replace(replace(pg_get_functiondef('metricas_privadas.construir(uuid,integer)'::regprocedure),
    'FROM public.products_services WHERE creador_id=p_vendedor; -- Administracion no lista publicaciones: solo totales.',
    'FROM public.products_services WHERE (p_vendedor IS NULL OR creador_id=p_vendedor);'),
    'FROM public.products_services p WHERE p.creador_id=p_vendedor),',
    'FROM public.products_services p WHERE (p_vendedor IS NULL OR p.creador_id=p_vendedor)),');
  IF (SELECT md5(regexp_replace(p.prosrc, '\s+', '', 'g')) FROM pg_catalog.pg_proc p
       WHERE p.oid = 'metricas_privadas.construir(uuid,integer)'::regprocedure) <> '18d12a0117c6b33370f5cd64058ac238' THEN
    RAISE EXCEPTION 'construir no regresó a como estaba';
  END IF;
END
$cambio$;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231004600';

COMMIT;
