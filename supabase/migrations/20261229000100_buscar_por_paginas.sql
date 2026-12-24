-- Buscar no se salta publicaciones: la base filtra, ordena y corta cada página.
--
-- Con ubicación, la base daba las 300 más cercanas (o las 500 más nuevas) de la zona, y la categoría, el tipo y el precio
-- se aplicaban después, sobre esas: con más publicaciones que ese tope, una que sí cumplía no salía. Sin ubicación, la
-- categoría viajaba como la lista de todas sus publicaciones, que la API corta en mil.
--
--   buscar_publicaciones(texto, categoría, tipo, precio, cuentas, zona, orden, desde, cuántas)
--       Un renglón: `total`, cuántas cumplen con todo, e `ids`, las de esa página en su orden. Más allá de la última
--       página `ids` va vacío y `total` sigue diciendo cuántas hay.
--
-- Solo da ids: el título, el precio y quién publica los lee la web después, con los permisos de quien busca.
--
-- SECURITY DEFINER porque mide sobre ubicacion_mapa, que nadie lee por la API: la celda pública de ~1 km, la misma de
-- search_nearby_products_v4, con el mismo redondeo del origen y del radio. Nunca lee el punto exacto, así que ninguna
-- combinación de búsquedas dice más que el mapa. Como se salta la RLS, repite sus reglas: solo publicaciones disponibles
-- y sin ocultar, de cuentas sin suspender y sin un bloqueo con quien busca, en cualquier sentido.
--
-- ORDEN CON LA WEB: da igual. La web nueva la usa si existe; si no, busca como hasta ahora. La de antes no la nombra.
-- No cambia tablas ni funciones que ya existan. Se puede repetir. Sin BEGIN/COMMIT: la transacción la pone quien la aplica.
-- Reversión: docs/rollback/20261229000100_buscar_por_paginas_rollback.sql
-- Prueba: scripts/test-buscar-por-paginas-sql.ts

SET LOCAL lock_timeout = '5s';

-- FRENO. Si la función no está, o es esta misma, sigue. Con otro cuerpo hay una versión posterior y no se pisa.
DO $freno$
DECLARE
  v_md5 text := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
                  WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'buscar_publicaciones'
                  ORDER BY p.oid DESC LIMIT 1);
BEGIN
  IF v_md5 <> '4522ee63a71fc4c33e2f760341837f3d' THEN
    RAISE EXCEPTION 'FRENO: buscar_publicaciones ya existe con otro cuerpo (md5 %). No se aplica nada.', v_md5;
  END IF;
END
$freno$;

CREATE OR REPLACE FUNCTION public.buscar_publicaciones(
  p_texto      text DEFAULT NULL,
  p_categoria  text DEFAULT NULL,
  p_tipo       text DEFAULT NULL,
  p_precio_min numeric DEFAULT NULL,
  p_precio_max numeric DEFAULT NULL,
  p_solo_de    uuid[] DEFAULT NULL,
  p_lat        double precision DEFAULT NULL,
  p_lng        double precision DEFAULT NULL,
  p_radio      integer DEFAULT 10000,
  p_orden      text DEFAULT 'newest',
  p_desde      integer DEFAULT 0,
  p_cuantas    integer DEFAULT 20
)
RETURNS TABLE (total integer, ids uuid[])
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
-- Un plan para cada búsqueda: con uno para todas, la zona y la categoría dejarían de usar sus índices.
SET plan_cache_mode = 'force_custom_plan'
AS $buscar$
DECLARE
  -- Las mismas letras que searchPattern (packages/shared/src/utils/profile-name.ts).
  c_con_acento CONSTANT text := 'áàâäãåāéèêëēíìîïīóòôöõōúùûüūñç';
  c_sin_acento CONSTANT text := 'aaaaaaaeeeeeiiiiioooooouuuuunc';
  v_texto      text   := nullif(translate(lower(btrim(p_texto)), c_con_acento, c_sin_acento), '');
  v_bloqueos   uuid[] := vicino_guard.bloqueados_conmigo();
  v_orden      text   := coalesce(p_orden, 'newest');
  v_categoria  uuid;
  v_centro     public.geography;
  v_radio      integer;
BEGIN
  IF p_lat IS NOT NULL OR p_lng IS NOT NULL THEN
    IF (p_lat BETWEEN -90 AND 90 AND p_lng BETWEEN -180 AND 180) IS NOT TRUE THEN
      RAISE EXCEPTION 'Esa ubicación no es válida.' USING ERRCODE = '22023';
    END IF;
    v_centro := public.ST_MakePoint(round(p_lng::numeric, 3)::double precision,
                                    round(p_lat::numeric, 3)::double precision)::public.geography;
    v_radio := least(greatest(ceil(coalesce(p_radio, 10000) / 100.0) * 100 + 100, 1000), 50000);
  ELSIF v_orden = 'nearest' THEN
    v_orden := 'newest';
  END IF;

  IF p_categoria IS NOT NULL THEN
    v_categoria := (SELECT c.id FROM public.categories c WHERE c.slug = p_categoria AND c.activo);
    -- Una categoría que no existe o está apagada no enseña nada, nunca todo.
    IF v_categoria IS NULL THEN
      RETURN QUERY SELECT 0, '{}'::uuid[];
      RETURN;
    END IF;
  END IF;

  RETURN QUERY
  WITH cumplen AS (
    SELECT ps.id, ps.created_at,
           -- En una categoría van primero las que la tienen como principal; por cercanía manda la distancia.
           (v_orden <> 'nearest' AND pc.is_primary IS FALSE) AS secundaria,
           CASE v_orden
             WHEN 'nearest'    THEN ceil(public.ST_Distance(ps.ubicacion_mapa::public.geography, v_centro) / 100)::numeric
             WHEN 'price_asc'  THEN ps.precio
             WHEN 'price_desc' THEN -ps.precio
             WHEN 'most_sold'  THEN -coalesce(ps.ventas_count, 0)
           END AS lugar
      FROM public.products_services ps
      JOIN public.profiles pr ON pr.id = ps.creador_id
      LEFT JOIN public.product_categories pc ON pc.product_id = ps.id AND pc.categoria_id = v_categoria
     WHERE ps.estatus = 'disponible' AND ps.is_hidden = false AND pr.is_hidden = false
       AND ps.creador_id <> ALL (v_bloqueos)
       AND (v_centro IS NULL OR (ps.ubicacion_mapa IS NOT NULL
             AND public.ST_DWithin(ps.ubicacion_mapa::public.geography, v_centro, v_radio)))
       AND (v_categoria IS NULL OR pc.categoria_id IS NOT NULL)
       AND (p_tipo IS NULL OR ps.tipo::text = p_tipo)
       AND (p_precio_min IS NULL OR ps.precio >= p_precio_min)
       AND (p_precio_max IS NULL OR ps.precio <= p_precio_max)
       AND (p_solo_de IS NULL OR ps.creador_id = ANY (p_solo_de))
       AND (v_texto IS NULL
            OR strpos(translate(lower(ps.titulo), c_con_acento, c_sin_acento), v_texto) > 0
            OR strpos(translate(lower(ps.descripcion), c_con_acento, c_sin_acento), v_texto) > 0
            -- El nombre que enseña la cuenta: el de la tienda, si tiene. La misma regla que publicProfileSearchFilter.
            OR strpos(translate(lower(CASE WHEN pr.es_vendedor AND pr.seller_type = 'business' THEN pr.nombre_negocio ELSE pr.nombre END),
                                c_con_acento, c_sin_acento), v_texto) > 0)
  )
  SELECT (SELECT count(*)::integer FROM cumplen),
         -- Sin precio o sin fecha van al final. La fecha y el id deshacen los empates siempre igual: entre dos páginas
         -- ninguna se repite ni se pierde.
         ARRAY(SELECT c.id FROM cumplen c
                ORDER BY c.secundaria, c.lugar NULLS LAST, c.created_at DESC NULLS LAST, c.id DESC
                LIMIT least(greatest(coalesce(p_cuantas, 20), 1), 100) OFFSET greatest(coalesce(p_desde, 0), 0));
END
$buscar$;

COMMENT ON FUNCTION public.buscar_publicaciones(text, text, text, numeric, numeric, uuid[], double precision, double precision, integer, text, integer, integer) IS
  'Una página de resultados de /buscar: cuántas publicaciones cumplen (total) y cuáles van en ella, en orden (ids). Los filtros van antes de contar. Distancias sobre la celda pública.';

REVOKE ALL ON FUNCTION public.buscar_publicaciones(text, text, text, numeric, numeric, uuid[], double precision, double precision, integer, text, integer, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.buscar_publicaciones(text, text, text, numeric, numeric, uuid[], double precision, double precision, integer, text, integer, integer)
  TO anon, authenticated, service_role;

DO $verifica$
DECLARE
  v_fn        CONSTANT regprocedure := 'public.buscar_publicaciones(text,text,text,numeric,numeric,uuid[],double precision,double precision,integer,text,integer,integer)'::regprocedure;
  v_cuerpo    CONSTANT text := (SELECT p.prosrc FROM pg_catalog.pg_proc p WHERE p.oid = v_fn);
  v_categoria CONSTANT text := (SELECT c.slug FROM public.categories c WHERE c.activo ORDER BY c.slug LIMIT 1);
  v_orden     text;
  v_ahora     integer;
  v_antes     integer;
BEGIN
  IF (SELECT count(*) FROM pg_catalog.pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'buscar_publicaciones') <> 1
     OR NOT has_function_privilege('anon', v_fn, 'EXECUTE')
     OR NOT has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
    RAISE EXCEPTION 'buscar_publicaciones: quedó repetida o con permisos inesperados';
  END IF;
  IF position('ubicacion_geo' IN v_cuerpo) > 0 THEN
    RAISE EXCEPTION 'buscar_publicaciones: lee el punto exacto';
  END IF;
  -- á à â, por número: si el archivo llegó con otra codificación, no se aplica.
  IF position(chr(225) || chr(224) || chr(226) IN v_cuerpo) = 0 THEN
    RAISE EXCEPTION 'buscar_publicaciones: las letras con acento llegaron cambiadas';
  END IF;

  -- Búsquedas de verdad en cada orden, con zona y sin ella. Si alguna falla, no se aplica nada.
  FOREACH v_orden IN ARRAY ARRAY['nearest', 'newest', 'price_asc', 'price_desc', 'most_sold'] LOOP
    PERFORM b.total FROM public.buscar_publicaciones(p_texto => 'a', p_categoria => v_categoria, p_orden => v_orden) b;
    PERFORM b.total FROM public.buscar_publicaciones(p_tipo => 'producto', p_precio_min => 1, p_precio_max => 1000,
      p_lat => 19.0437, p_lng => -98.1987, p_orden => v_orden) b;
  END LOOP;

  -- Sin filtros, en la misma zona cuenta lo mismo que la función de siempre, mientras no llegue a su tope.
  SELECT b.total, (SELECT count(*) FROM public.search_nearby_products_v4(19.0437, -98.1987, 10000, sin_limite => true))
    INTO v_ahora, v_antes
    FROM public.buscar_publicaciones(p_lat => 19.0437, p_lng => -98.1987, p_radio => 10000) b;
  IF v_antes < 500 AND v_ahora IS DISTINCT FROM v_antes THEN
    RAISE EXCEPTION 'buscar_publicaciones: cuenta % donde search_nearby_products_v4 da %', v_ahora, v_antes;
  END IF;
END
$verifica$;

NOTIFY pgrst, 'reload schema';
