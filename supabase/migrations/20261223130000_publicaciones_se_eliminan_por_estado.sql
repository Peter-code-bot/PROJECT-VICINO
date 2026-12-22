-- Una publicacion se elimina cambiando su estado, y su fila se queda.
--
-- Es lo que ya hace la app: deleteProduct escribe estatus = 'eliminado'. Aqui la base deja esa
-- como la unica forma de eliminar con la sesion de una persona.
--
-- Que NO cambia:
--   * Publicar, editar, pausar y eliminar desde la app.
--   * La baja de una cuenta: delete_user_data corre como su dueno y se lleva las publicaciones.
--   * service_role, que usan los guiones de mantenimiento.
--   * Ninguna fila.
--
-- Orden con la app: ninguno. Con esta migracion o sin ella, la app hace lo mismo.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261223130000_publicaciones_se_eliminan_por_estado_rollback.sql
-- Prueba: scripts/test-publicaciones-se-eliminan-por-estado-sql.ts

SET LOCAL lock_timeout = '5s';

-- Freno: otra politica de borrado querria decir que alguien mas cuenta con el.
DO $freno$
DECLARE
  v_politicas text[];
BEGIN
  SELECT array_agg(p.polname::text ORDER BY p.polname) INTO v_politicas
    FROM pg_policy p
   WHERE p.polrelid = 'public.products_services'::regclass
     AND p.polcmd IN ('d', '*');
  IF v_politicas IS DISTINCT FROM ARRAY['Sellers can delete own products'] THEN
    RAISE EXCEPTION 'las politicas de borrado de products_services no son las que se esperaban (%): no se aplico nada',
      coalesce(array_to_string(v_politicas, ', '), 'ninguna');
  END IF;
END
$freno$;

REVOKE DELETE ON public.products_services FROM PUBLIC, anon, authenticated;

-- Segundo candado, por si un dia se vuelve a dar el permiso a toda la tabla. Se apaga en lugar
-- de quitarse: asi revertir es volver a escribir su condicion.
ALTER POLICY "Sellers can delete own products" ON public.products_services
  USING (false);

COMMENT ON POLICY "Sellers can delete own products" ON public.products_services IS
  'Apagada desde 20261223130000: una publicacion se elimina con estatus = ''eliminado''.';

DO $verify$
DECLARE
  v_rol text;
BEGIN
  FOREACH v_rol IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF has_table_privilege(v_rol, 'public.products_services', 'DELETE') THEN
      RAISE EXCEPTION '% todavia puede quitar filas de products_services', v_rol;
    END IF;
  END LOOP;

  IF NOT (has_any_column_privilege('authenticated', 'public.products_services', 'INSERT')
          AND has_column_privilege('authenticated', 'public.products_services', 'estatus', 'UPDATE')
          AND has_table_privilege('service_role', 'public.products_services', 'DELETE')) THEN
    RAISE EXCEPTION 'se quito de mas: no se podria publicar, eliminar desde la app o dar mantenimiento';
  END IF;

  IF (SELECT pg_get_expr(p.polqual, p.polrelid) FROM pg_policy p
       WHERE p.polrelid = 'public.products_services'::regclass
         AND p.polname = 'Sellers can delete own products') IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'la politica de borrado de products_services no quedo apagada';
  END IF;
END
$verify$;
