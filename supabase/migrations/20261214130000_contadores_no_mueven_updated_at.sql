-- Los contadores del sistema dejan de mover products_services.updated_at.
--
-- increment_product_view suma una vista cada vez que se abre una ficha, y el
-- trigger products_updated_at (20260320000004) no tenia condicion: cada vista
-- avanzaba updated_at como si el vendedor hubiera editado la publicacion. Eso
-- cambiaba la version con la que el minimapa revalida su lectura y la clave de
-- su imagen en las aproximadas, sin que cambiara nada visible. La condicion
-- cubre igual ventas_count (lo suman los triggers de sale_confirmations) y
-- favoritos_count.
--
-- Solo se recrea el trigger de esta tabla, con una condicion. La funcion
-- public.handle_updated_at() la comparten otras tablas y no se toca. Ningun
-- feed ni el sitemap ordenan por updated_at.
--
-- Lo que cambia: un UPDATE que solo mueve contadores deja updated_at como
-- estaba. Lo demas sigue igual: cualquier otro UPDATE (tambien guardar sin
-- cambios) lo mueve, y un updated_at puesto a mano nunca se queda, ni junto
-- con un contador. Un UPDATE que mueva un contador y otra columna a la vez no
-- lo mueve: hoy no existe ninguno (cada contador lo suma su propia funcion).
--
-- La condicion nombra solo los contadores y updated_at. Con NEW entero
-- (to_jsonb(NEW)) no se puede: la tabla tiene columnas generadas
-- (search_vector, ubicacion_mapa, ubicacion_publica) y Postgres rechaza esa
-- referencia en el WHEN de un trigger BEFORE.
--
-- Prueba: scripts/test-contadores-updated-at-sql.ts (PGlite, en security.yml).
-- Reversion: docs/rollback/20261214130000_contadores_no_mueven_updated_at_rollback.sql
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE TRIGGER products_updated_at
  BEFORE UPDATE ON public.products_services
  FOR EACH ROW
  WHEN (OLD.updated_at IS DISTINCT FROM NEW.updated_at
    OR (OLD.vistas_count, OLD.ventas_count, OLD.favoritos_count)
      IS NOT DISTINCT FROM (NEW.vistas_count, NEW.ventas_count, NEW.favoritos_count))
  EXECUTE FUNCTION public.handle_updated_at();

-- Autocomprobacion: un solo trigger, BEFORE UPDATE por fila (tgtype 19), con
-- condicion y sobre la funcion de siempre. Si no, la transaccion se deshace.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger t
    WHERE t.tgrelid = 'public.products_services'::regclass
      AND t.tgname = 'products_updated_at'
      AND NOT t.tgisinternal
      AND t.tgenabled = 'O'
      AND t.tgtype = 19
      AND t.tgqual IS NOT NULL
      AND t.tgfoid = 'public.handle_updated_at()'::regprocedure
      AND pg_catalog.pg_get_triggerdef(t.oid) LIKE '%vistas_count%'
  ) THEN
    RAISE EXCEPTION 'products_updated_at no quedo con la condicion de los contadores';
  END IF;
END
$$;
