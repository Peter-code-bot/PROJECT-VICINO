-- Las categorías de una publicación cambian de una vez.
--
--   cambiar_categorias_de_publicacion(publicación, categorías)
--       Deja exactamente esa lista: de una a tres, sin repetir, y la primera es la principal. Todo va en una sola
--       llamada: si algo no vale o falla, la lista se queda como estaba. Nunca deja a la publicación sin ninguna.
--
-- Corre con los permisos de quien llama, así que las políticas de product_categories siguen decidiendo. De
-- products_services solo lee y aparta la fila, con columnas que authenticated ya puede leer; no escribe en ella.
--
-- QUITA FILAS, solo dentro de la función: las de esa publicación que ya no van en la lista nueva.
--
-- ORDEN CON LA WEB: ninguno. La web la usa si existe; si no, guarda las categorías como hasta ahora.
-- Se puede repetir. Sin BEGIN/COMMIT: la transacción la pone quien la aplica.
-- Reversión: docs/rollback/20261227000200_categorias_de_publicacion_de_una_vez_rollback.sql
-- Prueba: scripts/test-categorias-de-publicacion-sql.ts

SET LOCAL lock_timeout = '5s';

-- FRENO. Si la función no está, o es esta misma, sigue. Con otro cuerpo hay una versión posterior y no se pisa.
DO $freno$
DECLARE
  v_md5 text := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
                  WHERE p.oid = to_regprocedure('public.cambiar_categorias_de_publicacion(uuid,text[])'));
BEGIN
  IF v_md5 <> 'b57c1bc5200fb2e3214f31577d80a53e' THEN
    RAISE EXCEPTION 'FRENO: cambiar_categorias_de_publicacion ya existe con otro cuerpo (md5 %). No se aplica nada.', v_md5;
  END IF;
END
$freno$;

-- search_path es public y no vacío: el tope de tres (check_max_3_categories) nombra su tabla sin esquema.
CREATE OR REPLACE FUNCTION public.cambiar_categorias_de_publicacion(p_publicacion uuid, p_categorias text[])
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = 'public'
AS $cambiar$
DECLARE
  v_ids uuid[];
BEGIN
  -- count(DISTINCT) no cuenta los nulos: una lista con uno tampoco pasa.
  IF p_categorias IS NULL OR cardinality(p_categorias) NOT BETWEEN 1 AND 3
     OR (SELECT count(DISTINCT c.slug) FROM unnest(p_categorias) AS c(slug)) <> cardinality(p_categorias) THEN
    RAISE EXCEPTION 'Elige de una a tres categorías, sin repetir.' USING ERRCODE = '22023';
  END IF;

  -- Aparta la publicación: otro cambio de la misma espera su turno, y así nunca queda una mezcla de los dos.
  PERFORM 1 FROM public.products_services p
    WHERE p.id = p_publicacion AND p.creador_id = (SELECT auth.uid()) AND p.estatus <> 'eliminado'
      FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Esa publicación no está disponible o no te pertenece.' USING ERRCODE = 'P0002';
  END IF;

  SELECT array_agg(c.id ORDER BY pedida.lugar) INTO v_ids
    FROM unnest(p_categorias) WITH ORDINALITY AS pedida(slug, lugar)
    JOIN public.categories c ON c.slug = pedida.slug AND c.activo;
  IF cardinality(v_ids) IS DISTINCT FROM cardinality(p_categorias) THEN
    RAISE EXCEPTION 'Una de esas categorías ya no está disponible. Elige otra.'
      USING ERRCODE = '22023', HINT = 'categoria_no_disponible';
  END IF;

  -- Solo caben una principal y tres en total: primero se deja libre el lugar y después entran las que faltan.
  UPDATE public.product_categories pc SET is_primary = false
   WHERE pc.product_id = p_publicacion AND pc.is_primary AND pc.categoria_id <> v_ids[1];
  DELETE FROM public.product_categories pc
   WHERE pc.product_id = p_publicacion AND pc.categoria_id <> ALL (v_ids);
  INSERT INTO public.product_categories (product_id, categoria_id, is_primary)
    SELECT p_publicacion, nueva.id, nueva.lugar = 1
      FROM unnest(v_ids) WITH ORDINALITY AS nueva(id, lugar)
     WHERE NOT EXISTS (SELECT 1 FROM public.product_categories ya
                        WHERE ya.product_id = p_publicacion AND ya.categoria_id = nueva.id);
  UPDATE public.product_categories pc SET is_primary = true
   WHERE pc.product_id = p_publicacion AND pc.categoria_id = v_ids[1] AND NOT pc.is_primary;
END
$cambiar$;

COMMENT ON FUNCTION public.cambiar_categorias_de_publicacion(uuid, text[]) IS
  'Deja en una publicación propia exactamente esas categorías (de una a tres; la primera es la principal), de una vez.';

REVOKE ALL ON FUNCTION public.cambiar_categorias_de_publicacion(uuid, text[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cambiar_categorias_de_publicacion(uuid, text[]) TO authenticated;

DO $verifica$
DECLARE
  v_fn    CONSTANT regprocedure := 'public.cambiar_categorias_de_publicacion(uuid,text[])'::regprocedure;
  v_tabla CONSTANT regclass     := 'public.product_categories'::regclass;
BEGIN
  IF (SELECT p.prosecdef FROM pg_catalog.pg_proc p WHERE p.oid = v_fn)
     OR NOT has_function_privilege('authenticated', v_fn, 'EXECUTE')
     OR has_function_privilege('anon', v_fn, 'EXECUTE') THEN
    RAISE EXCEPTION 'cambiar_categorias_de_publicacion: permisos inesperados';
  END IF;
  -- Con los permisos de quien llama: si la tabla no los da, la función no serviría.
  IF NOT (SELECT c.relrowsecurity FROM pg_catalog.pg_class c WHERE c.oid = v_tabla)
     OR NOT has_table_privilege('authenticated', v_tabla, 'SELECT')
     OR NOT has_table_privilege('authenticated', v_tabla, 'INSERT')
     OR NOT has_table_privilege('authenticated', v_tabla, 'DELETE')
     OR NOT has_column_privilege('authenticated', v_tabla, 'is_primary', 'UPDATE') THEN
    RAISE EXCEPTION 'product_categories: sin RLS, o authenticated no puede cambiarla';
  END IF;
END
$verifica$;

NOTIFY pgrst, 'reload schema';
