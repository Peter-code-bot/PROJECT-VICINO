-- "Cerca de ti", el feed, la busqueda, "vendedores cerca" y el podio dejan de
-- calcular sobre el punto PRIVADO de cada publicacion.
--
-- QUE CAMBIA. search_nearby_products_v4 (sus tres ramas), count_nearby_vendors
-- y get_ranking_hiperlocal calculaban la distancia, el filtro de radio y el
-- orden sobre products_services.ubicacion_geo: el punto exacto que el vendedor
-- marca al publicar y que ningun cliente puede leer (20260913140000). Desde
-- aqui los tres calculan sobre ubicacion_mapa, la celda publica de ~1 km de
-- esa misma publicacion (20260930220000): la que ya ensenan la ficha y el mapa.
--
-- POR QUE NO BASTABA CON REDONDEAR. La distancia salia redondeada a 100 m y el
-- origen entraba redondeado a 3 decimales, pero lo redondeado era la SALIDA:
-- la entrada seguia siendo el punto exacto, y una salida redondeada de una
-- entrada exacta sigue dependiendo de la entrada exacta. La garantia que
-- importa es otra, y es facil de enunciar: si todo lo que devuelve la funcion
-- -- filas, distancia, orden, conteo -- depende solo del punto publico y de los
-- argumentos, ninguna cantidad de consultas revela algo mas fino que el punto
-- publico. Eso es lo que deja esta migracion, y el DO del final lo comprueba:
-- ninguna de las tres funciones menciona ya ubicacion_geo.
--
-- POR QUE ubicacion_mapa (~1 km) Y NO ubicacion_publica (~110 m). Decidida por
-- recomendacion; la revisan Pedro y Alejandro.
--   * ~1 km es el nivel publico que fijo S10 y el que hoy ensena la pantalla:
--     el minimapa de la ficha (lib/geo/product-map-zone.ts) y /mapa con v2.
--   * ~110 m sigue siendo una decision de producto pendiente: la columna nacio
--     sin privilegio para clientes, solo la lee v3, y la app solo llama a v3
--     con VICINO_MAPA_RPC=v3 (docs/MAPA-PUNTOS-PRECISOS-2026-10-20.md). Usarla
--     aqui pondria los ~110 m en el feed por la puerta de atras, y tambien para
--     anon.
--   * ubicacion_publica_punto(), el dato autorizado del PR #101, vive en una
--     migracion que todavia no esta en master. Cuando #101 se fusione, estas
--     tres funciones pueden pasar a ubicacion_publica_punto(..., 2), para que
--     quien eligio ubicacion exacta tenga distancias exactas; para la
--     privacidad no hace falta. Y si producto enciende los ~110 m del mapa,
--     "Cerca de ti" debe pasar a la misma rejilla en la misma decision.
--
-- QUE NOTA EL USUARIO. El carrusel "Cerca de ti" no pinta la distancia
-- (components/shared/location-bar.tsx no se la pasa a ProductCarousel) y el
-- podio no pinta distancia_aprox. Cambia el orden: primero por celda y, dentro
-- de la misma celda, lo mas nuevo primero. Y el radio se mide sobre la celda,
-- asi que cerca del borde una publicacion puede entrar o salir por menos de
-- ~0.8 km: poco frente a los radios de 5 a 10 km del home, y el mismo criterio
-- que ya usa el modo 'nearby' del mapa.
--
-- DE DONDE SALEN LOS CUERPOS. De pg_get_functiondef en PRODUCCION (6-dic-2026,
-- solo lectura), no de los archivos del repo: 20261003213000 reescribio en la
-- base search_nearby_products_v4 y get_ranking_hiperlocal con regexp_replace
-- (profile_public_name), asi que ningun archivo tiene su cuerpo vivo. Se cambio
-- la columna de ubicacion: ps.ubicacion_geo pasa a ps.ubicacion_mapa (con
-- ::geography donde se mide en metros). Y una cosa mas, en el podio: el ultimo
-- producto del vendedor se desempata tambien por id, para que dos con el mismo
-- created_at en celdas distintas no den una distancia distinta en cada
-- llamada. Las firmas son las vivas, sin un caracter de diferencia: CREATE OR
-- REPLACE reemplaza en vez de crear una sobrecarga (ver 20260826410000), la ACL
-- se conserva y los tipos generados no cambian.
--
-- EL INDICE. Medir en metros exige geography, y el GiST de ubicacion_mapa
-- (idx_products_services_mapa) es de geometry. Se anade uno de expresion sobre
-- (ubicacion_mapa::geography), con el mismo predicado parcial, para que el
-- radio y el orden por cercania sigan teniendo indice. Un indice de expresion
-- nace sin estadisticas, asi que la migracion termina con un ANALYZE.
--
-- Solo base: ningun archivo de apps/web cambia.
-- Aplicar: node scripts/apply-migration.mjs supabase/migrations/20261206230000_cerca_de_ti_sobre_el_punto_publico.sql
-- Reversion: docs/rollback/20261206230000_cerca_de_ti_sobre_el_punto_publico_rollback.sql

-- El indice toma SHARE sobre products_services mientras se construye
-- (milisegundos con los cientos de filas de hoy). Si no consigue el candado en
-- 5 s, la migracion entera aborta en vez de hacer fila.
SET LOCAL lock_timeout = '5s';

CREATE INDEX IF NOT EXISTS idx_products_services_mapa_geog
  ON public.products_services USING gist ((ubicacion_mapa::geography))
  WHERE ubicacion_mapa IS NOT NULL AND estatus = 'disponible' AND is_hidden = false;

-- 1/3 Feed, busqueda y "Cerca de ti".
CREATE OR REPLACE FUNCTION public.search_nearby_products_v4(user_lat double precision, user_lng double precision, radius_meters integer DEFAULT 25000, search_term text DEFAULT NULL::text, seller_ids uuid[] DEFAULT NULL::uuid[], cursor_time timestamp with time zone DEFAULT NULL::timestamp with time zone, cursor_id uuid DEFAULT NULL::uuid, result_limit integer DEFAULT 150, restrict_seller_mode boolean DEFAULT false, sort_by_distance boolean DEFAULT false, sin_limite boolean DEFAULT false)
 RETURNS TABLE(id uuid, titulo text, precio numeric, imagen_principal text, categoria text, slug text, precio_negociable boolean, created_at timestamp with time zone, ventas_count integer, tipo text, tipo_entrega text, distance_meters double precision, profiles jsonb, product_categories jsonb, modo_precio text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  s_lat FLOAT; s_lng FLOAT; s_radius INT; safe_limit INT;
  v_viewer UUID;
  s_term TEXT;
  -- Techo de la rama /buscar. Ver nota 82 arriba.
  search_hard_cap CONSTANT INT := 500;
  -- Mapa de acentos construido con chr(), no con un literal.
  --
  -- Es deliberado y cuesta unas lineas de mas: el archivo queda en ASCII puro,
  -- asi que ninguna conversion de codificacion ni ningun escape mal
  -- interpretado puede corromperlo. Un literal con acentos de verdad se veria
  -- identico en el editor y podria llegar mutilado a produccion sin que nada lo
  -- delate. El primer intento de esta misma migracion uso escapes Unicode y
  -- acabo con bytes NUL dentro; por eso no hay ni una barra invertida aqui.
  --
  -- Se aplica lower() antes de traducir, asi que solo hacen falta minusculas.
  -- Comprobado contra produccion: 'Aros de Sandia' con tilde -> 'aros de sandia'.
  v_acentos CONSTANT TEXT :=
      chr(225) ||
      chr(224) ||
      chr(226) ||
      chr(228) ||
      chr(233) ||
      chr(232) ||
      chr(234) ||
      chr(235) ||
      chr(237) ||
      chr(236) ||
      chr(238) ||
      chr(239) ||
      chr(243) ||
      chr(242) ||
      chr(244) ||
      chr(246) ||
      chr(250) ||
      chr(249) ||
      chr(251) ||
      chr(252) ||
      chr(241) ||
      chr(231);
  v_llanos  CONSTANT TEXT := 'aaaaeeeeiiiioooouuuunc';
BEGIN
  IF (cursor_time IS NULL) <> (cursor_id IS NULL) THEN
    RAISE EXCEPTION 'cursor_time and cursor_id must be provided together' USING ERRCODE = '22023';
  END IF;

  s_lat := ROUND(user_lat::numeric, 3)::FLOAT;
  s_lng := ROUND(user_lng::numeric, 3)::FLOAT;
  s_radius := LEAST(GREATEST((CEIL(radius_meters::FLOAT / 100) * 100 + 100)::INT, 1000), 50000);

  safe_limit := LEAST(GREATEST(COALESCE(result_limit, 150), 1), 300);

  -- Quien mira. Para anon es NULL, y entonces no hay bloqueos que aplicar.
  v_viewer := (SELECT auth.uid());

  -- Patron de busqueda con los comodines de LIKE escapados. El orden importa:
  -- primero la barra invertida, o se escaparian las barras que acabamos de
  -- introducir.
  IF search_term IS NOT NULL AND trim(search_term) <> '' THEN
    s_term := '%'
      || translate(lower(replace(replace(replace(search_term, '\', '\\'), '%', '\%'), '_', '\_')), v_acentos, v_llanos)
      || '%';
  END IF;

  -- Rama 1: "Cerca de Ti"
  IF sort_by_distance THEN
    RETURN QUERY
    SELECT ps.id, ps.titulo, ps.precio, ps.imagen_principal, ps.categoria, ps.slug, ps.precio_negociable,
           ps.created_at, ps.ventas_count,
           ps.tipo::TEXT,
           ps.tipo_entrega::TEXT,
           (CEIL(ST_Distance(ps.ubicacion_mapa::geography, ST_MakePoint(s_lng, s_lat)::geography) / 100) * 100)::FLOAT AS distance_meters,
           jsonb_build_object('nombre', public.profile_public_name(pr.nombre, pr.es_vendedor, pr.seller_type, pr.nombre_negocio), 'trust_level', pr.trust_level::TEXT, 'average_rating', pr.average_rating, 'reviews_count', pr.reviews_count) AS profiles,
           COALESCE((SELECT jsonb_agg(jsonb_build_object('is_primary', pc.is_primary, 'categories', jsonb_build_object('slug', c.slug, 'nombre', c.nombre))) FROM product_categories pc JOIN categories c ON c.id = pc.categoria_id WHERE pc.product_id = ps.id), '[]'::jsonb) AS product_categories,
           ps.modo_precio::TEXT
    FROM products_services ps JOIN profiles pr ON pr.id = ps.creador_id
    WHERE ps.estatus = 'disponible' AND ps.is_hidden = FALSE
      AND pr.is_hidden = FALSE
      AND ps.ubicacion_mapa IS NOT NULL AND ST_DWithin(ps.ubicacion_mapa::geography, ST_MakePoint(s_lng, s_lat)::geography, s_radius)
      AND (s_term IS NULL OR translate(lower(ps.titulo), v_acentos, v_llanos) LIKE s_term OR translate(lower(ps.descripcion), v_acentos, v_llanos) LIKE s_term OR (restrict_seller_mode = FALSE AND seller_ids IS NOT NULL AND ps.creador_id = ANY(seller_ids)))
      AND (restrict_seller_mode = FALSE OR (seller_ids IS NOT NULL AND ps.creador_id = ANY(seller_ids)))
      AND (cursor_time IS NULL OR (ps.created_at, ps.id) < (cursor_time, cursor_id))
      AND (v_viewer IS NULL OR NOT EXISTS (
            SELECT 1 FROM user_blocks ub
            WHERE (ub.blocker_id = v_viewer AND ub.blocked_id = ps.creador_id)
               OR (ub.blocker_id = ps.creador_id AND ub.blocked_id = v_viewer)))
    ORDER BY ps.ubicacion_mapa::geography <-> ST_MakePoint(s_lng, s_lat)::geography, ps.created_at DESC, ps.id DESC LIMIT safe_limit;
    RETURN;
  END IF;

  -- Rama 2: /buscar
  -- Antes esto decia `IF result_limit IS NULL`. El nulo hacia de INTERRUPTOR
  -- DE RAMA sobre un parametro que se llama "limite", que es demasiado listo:
  -- el tipo generado de Supabase no sabe declarar un argumento nulable, asi
  -- que /buscar no podia expresar su propia rama sin un cast. Ahora la rama
  -- tiene su propio nombre y result_limit vuelve a significar solo "limite".
  IF sin_limite THEN
    RETURN QUERY
    SELECT ps.id, ps.titulo, ps.precio, ps.imagen_principal, ps.categoria, ps.slug, ps.precio_negociable,
           ps.created_at, ps.ventas_count,
           ps.tipo::TEXT,
           ps.tipo_entrega::TEXT,
           NULL::FLOAT AS distance_meters,
           jsonb_build_object('nombre', public.profile_public_name(pr.nombre, pr.es_vendedor, pr.seller_type, pr.nombre_negocio), 'trust_level', pr.trust_level::TEXT, 'average_rating', pr.average_rating, 'reviews_count', pr.reviews_count) AS profiles,
           COALESCE((SELECT jsonb_agg(jsonb_build_object('is_primary', pc.is_primary, 'categories', jsonb_build_object('slug', c.slug, 'nombre', c.nombre))) FROM product_categories pc JOIN categories c ON c.id = pc.categoria_id WHERE pc.product_id = ps.id), '[]'::jsonb) AS product_categories,
           ps.modo_precio::TEXT
    FROM products_services ps JOIN profiles pr ON pr.id = ps.creador_id
    WHERE ps.estatus = 'disponible' AND ps.is_hidden = FALSE
      AND pr.is_hidden = FALSE
      AND ps.ubicacion_mapa IS NOT NULL AND ST_DWithin(ps.ubicacion_mapa::geography, ST_MakePoint(s_lng, s_lat)::geography, s_radius)
      AND (s_term IS NULL OR translate(lower(ps.titulo), v_acentos, v_llanos) LIKE s_term OR translate(lower(ps.descripcion), v_acentos, v_llanos) LIKE s_term OR (restrict_seller_mode = FALSE AND seller_ids IS NOT NULL AND ps.creador_id = ANY(seller_ids)))
      AND (restrict_seller_mode = FALSE OR (seller_ids IS NOT NULL AND ps.creador_id = ANY(seller_ids)))
      AND (cursor_time IS NULL OR (ps.created_at, ps.id) < (cursor_time, cursor_id))
      AND (v_viewer IS NULL OR NOT EXISTS (
            SELECT 1 FROM user_blocks ub
            WHERE (ub.blocker_id = v_viewer AND ub.blocked_id = ps.creador_id)
               OR (ub.blocker_id = ps.creador_id AND ub.blocked_id = v_viewer)))
    ORDER BY ps.created_at DESC, ps.id DESC LIMIT search_hard_cap;
    RETURN;
  END IF;

  -- Rama 3: feed inicial / load-more / universitario
  RETURN QUERY
  SELECT ps.id, ps.titulo, ps.precio, ps.imagen_principal, ps.categoria, ps.slug, ps.precio_negociable,
         ps.created_at, ps.ventas_count,
         ps.tipo::TEXT,
         ps.tipo_entrega::TEXT,
         NULL::FLOAT AS distance_meters,
         jsonb_build_object('nombre', public.profile_public_name(pr.nombre, pr.es_vendedor, pr.seller_type, pr.nombre_negocio), 'trust_level', pr.trust_level::TEXT, 'average_rating', pr.average_rating, 'reviews_count', pr.reviews_count) AS profiles,
         COALESCE((SELECT jsonb_agg(jsonb_build_object('is_primary', pc.is_primary, 'categories', jsonb_build_object('slug', c.slug, 'nombre', c.nombre))) FROM product_categories pc JOIN categories c ON c.id = pc.categoria_id WHERE pc.product_id = ps.id), '[]'::jsonb) AS product_categories,
         ps.modo_precio::TEXT
  FROM products_services ps JOIN profiles pr ON pr.id = ps.creador_id
  WHERE ps.estatus = 'disponible' AND ps.is_hidden = FALSE
    AND pr.is_hidden = FALSE
    AND ps.ubicacion_mapa IS NOT NULL AND ST_DWithin(ps.ubicacion_mapa::geography, ST_MakePoint(s_lng, s_lat)::geography, s_radius)
    AND (s_term IS NULL OR translate(lower(ps.titulo), v_acentos, v_llanos) LIKE s_term OR translate(lower(ps.descripcion), v_acentos, v_llanos) LIKE s_term OR (restrict_seller_mode = FALSE AND seller_ids IS NOT NULL AND ps.creador_id = ANY(seller_ids)))
    AND (restrict_seller_mode = FALSE OR (seller_ids IS NOT NULL AND ps.creador_id = ANY(seller_ids)))
    AND (cursor_time IS NULL OR (ps.created_at, ps.id) < (cursor_time, cursor_id))
    AND (v_viewer IS NULL OR NOT EXISTS (
          SELECT 1 FROM user_blocks ub
          WHERE (ub.blocker_id = v_viewer AND ub.blocked_id = ps.creador_id)
             OR (ub.blocker_id = ps.creador_id AND ub.blocked_id = v_viewer)))
  ORDER BY ps.created_at DESC, ps.id DESC LIMIT safe_limit;
END;
$function$;

-- 2/3 "Vendedores cerca" (la tarjeta de zona del home).
CREATE OR REPLACE FUNCTION public.count_nearby_vendors(user_lat double precision, user_lng double precision, radius_meters integer DEFAULT 5000)
 RETURNS integer
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  s_lat FLOAT;
  s_lng FLOAT;
  s_radius INT;
  v_viewer UUID;
  v_total INT;
BEGIN
  -- Mismo redondeo que la v4: mantiene la cuadricula de privacidad y hace que
  -- las dos llamadas del home hablen de la misma zona.
  s_lat := ROUND(user_lat::numeric, 3)::FLOAT;
  s_lng := ROUND(user_lng::numeric, 3)::FLOAT;
  s_radius := LEAST(GREATEST((CEIL(radius_meters::FLOAT / 100) * 100 + 100)::INT, 1000), 50000);

  v_viewer := (SELECT auth.uid());

  SELECT count(DISTINCT ps.creador_id)::INT INTO v_total
  FROM products_services ps
  JOIN profiles pr ON pr.id = ps.creador_id
  WHERE ps.estatus = 'disponible'
    AND ps.is_hidden = FALSE
    AND pr.is_hidden = FALSE
    AND ps.ubicacion_mapa IS NOT NULL
    AND ST_DWithin(ps.ubicacion_mapa::geography, ST_MakePoint(s_lng, s_lat)::geography, s_radius)
    AND (v_viewer IS NULL OR NOT EXISTS (
          SELECT 1 FROM user_blocks ub
          WHERE (ub.blocker_id = v_viewer AND ub.blocked_id = ps.creador_id)
             OR (ub.blocker_id = ps.creador_id AND ub.blocked_id = v_viewer)));

  RETURN COALESCE(v_total, 0);
END;
$function$;

-- 3/3 El podio hiperlocal.
CREATE OR REPLACE FUNCTION public.get_ranking_hiperlocal(p_category_id uuid, p_period text, p_user_lat double precision, p_user_lng double precision, p_radius_meters integer DEFAULT 5000, p_limit integer DEFAULT 10)
 RETURNS TABLE(rank integer, seller_id uuid, display_name text, foto text, composite_score numeric, trust_points integer, is_confiable boolean, distancia_aprox integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF p_period !~ '^\d{4}-(0[1-9]|1[0-2])$' THEN
    RAISE EXCEPTION 'invalid period format (expected YYYY-MM): %', p_period;
  END IF;
  IF p_radius_meters IS NULL OR p_radius_meters NOT BETWEEN 100 AND 50000 THEN
    RAISE EXCEPTION 'p_radius_meters must be between 100 and 50000';
  END IF;
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'p_limit must be between 1 and 100';
  END IF;
  IF p_user_lat IS NULL OR ABS(p_user_lat) > 90 THEN
    RAISE EXCEPTION 'p_user_lat out of range';
  END IF;
  IF p_user_lng IS NULL OR ABS(p_user_lng) > 180 THEN
    RAISE EXCEPTION 'p_user_lng out of range';
  END IF;

  RETURN QUERY
  WITH
  user_point AS (
    SELECT
      ST_MakePoint(
        ROUND(p_user_lng::numeric, 3)::DOUBLE PRECISION,
        ROUND(p_user_lat::numeric, 3)::DOUBLE PRECISION
      )::geography AS geog,
      (CEIL(p_radius_meters::FLOAT / 100) * 100 + 100)::INT AS radius
  ),
  -- profiles.is_hidden = FALSE is filtered HERE (upstream of ROW_NUMBER) on
  -- purpose: if we filtered hidden sellers in the final JOIN instead, they
  -- would still get a rank number assigned by ROW_NUMBER() and then disappear
  -- from the result, leaving gaps like {1, 2, 4, 5}.
  seller_latest_product AS (
    SELECT
      sr.seller_id,
      sr.composite_score,
      sr.ventas_count,
      sr.trust_points_snapshot,
      sr.computed_at,
      (
        SELECT ps.ubicacion_mapa::geography
        FROM products_services ps
        WHERE ps.creador_id    = sr.seller_id
          AND ps.categoria_id  = p_category_id
          AND ps.estatus       = 'disponible'
          AND ps.is_hidden     = FALSE
          AND ps.ubicacion_mapa IS NOT NULL
        ORDER BY ps.created_at DESC, ps.id DESC
        LIMIT 1
      ) AS geog
    FROM seller_rankings sr
    JOIN profiles pf
      ON  pf.id        = sr.seller_id
      AND pf.is_hidden = FALSE
    WHERE sr.category_id = p_category_id
      AND sr.period      = p_period
  ),
  filtered AS (
    SELECT
      slp.seller_id,
      slp.composite_score,
      slp.ventas_count,
      slp.trust_points_snapshot,
      slp.computed_at,
      (FLOOR(ST_Distance(slp.geog, up.geog) / 100) * 100)::INT AS distancia_aprox
    FROM seller_latest_product slp
    CROSS JOIN user_point up
    WHERE slp.geog IS NOT NULL
      AND ST_DWithin(slp.geog, up.geog, up.radius)
  ),
  ordered AS (
    SELECT
      f.*,
      ROW_NUMBER() OVER (
        ORDER BY f.composite_score        DESC,
                 f.ventas_count           DESC,
                 f.trust_points_snapshot  DESC,
                 f.computed_at            ASC
      )::INT AS rank
    FROM filtered f
  )
  SELECT
    o.rank,
    o.seller_id,
    public.profile_public_name(p.nombre, p.es_vendedor, p.seller_type, p.nombre_negocio) AS display_name,
    p.foto,
    o.composite_score,
    p.trust_points,
    (p.trust_level IN ('confiable', 'estrella', 'elite')) AS is_confiable,
    o.distancia_aprox
  FROM ordered o
  JOIN profiles p ON p.id = o.seller_id
  ORDER BY o.rank
  LIMIT p_limit;
END;
$function$;

DO $verify$
DECLARE
  v_fn text;
  v_n integer;
  v_src text;
  v_oid oid;
  v_expr text;
BEGIN
  FOREACH v_fn IN ARRAY ARRAY['search_nearby_products_v4', 'count_nearby_vendors', 'get_ranking_hiperlocal'] LOOP
    SELECT count(*), max(p.prosrc), (array_agg(p.oid))[1] INTO v_n, v_src, v_oid
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname = v_fn;
    IF v_n <> 1 THEN
      RAISE EXCEPTION '% quedo duplicada o ausente (% definiciones): una firma distinta habria creado una sobrecarga', v_fn, v_n;
    END IF;
    IF position('ubicacion_geo' IN v_src) > 0 THEN
      RAISE EXCEPTION '% sigue leyendo el punto privado (ubicacion_geo)', v_fn;
    END IF;
    IF position('ubicacion_mapa' IN v_src) = 0 THEN
      RAISE EXCEPTION '% no lee el punto publico (ubicacion_mapa)', v_fn;
    END IF;
    -- La app las llama como anon (el feed del invitado) y como authenticated.
    -- CREATE OR REPLACE conserva la ACL; esto confirma que nada la cambio.
    IF NOT has_function_privilege('anon', v_oid, 'EXECUTE')
       OR NOT has_function_privilege('authenticated', v_oid, 'EXECUTE') THEN
      RAISE EXCEPTION '% ya no se puede llamar como anon o authenticated', v_fn;
    END IF;
  END LOOP;
  -- La celda sigue siendo una columna GENERADA que redondea el punto privado a
  -- 2 decimales (~1 km): nadie la escribe a mano, nunca es un punto inventado
  -- y nunca es mas fina que la celda publica. Si alguien la hubiera cambiado a
  -- 3 decimales en la base, esta migracion no debe aplicarse encima.
  IF (SELECT a.attgenerated FROM pg_attribute a
       WHERE a.attrelid = 'public.products_services'::regclass AND a.attname = 'ubicacion_mapa') IS DISTINCT FROM 's' THEN
    RAISE EXCEPTION 'ubicacion_mapa dejo de ser una columna generada';
  END IF;
  SELECT pg_get_expr(d.adbin, d.adrelid) INTO v_expr
    FROM pg_attrdef d
    JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
   WHERE a.attrelid = 'public.products_services'::regclass AND a.attname = 'ubicacion_mapa';
  IF v_expr IS NULL OR position('ubicacion_geo' IN v_expr) = 0
     OR (length(v_expr) - length(replace(v_expr, '::numeric, 2)', ''))) / length('::numeric, 2)') <> 2 THEN
    RAISE EXCEPTION 'ubicacion_mapa ya no redondea las dos coordenadas a 2 decimales: %', v_expr;
  END IF;
END;
$verify$;

-- El indice de expresion nace sin estadisticas: sin ellas el planificador
-- estima a ciegas cuantas filas caen en el radio.
ANALYZE public.products_services;

NOTIFY pgrst, 'reload schema';

-- VERIFY (tras aplicar, como postgres):
--   SELECT proname, position('ubicacion_geo' IN prosrc) FROM pg_proc
--    WHERE proname IN ('search_nearby_products_v4','count_nearby_vendors','get_ranking_hiperlocal');
--   -- esperado: una fila por funcion, todas con 0
--   SELECT indexname FROM pg_indexes WHERE indexname = 'idx_products_services_mapa_geog';  -- 1 fila
