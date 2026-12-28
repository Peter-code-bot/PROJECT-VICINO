-- En el ranking, dos que empatan en todo no cambian de lugar.
--
-- get_ranking_hiperlocal ordena por puntos, ventas, confianza y la hora en que se calculo, que es la misma para todas las
-- filas de una corrida: con un empate completo, quien iba primero dependia de como estuvieran guardadas. Ahora decide el id de
-- la cuenta, que no cambia. Lo demas del cuerpo es el de 20261206230000.
--
-- Orden con la web: da igual, devuelve lo mismo que antes.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede aplicar dos veces.
-- Reversion: docs/rollback/20261231006300_ranking_los_empates_no_se_mueven_rollback.sql
-- Prueba: scripts/test-ranking-de-punta-a-punta-sql.ts

SET LOCAL lock_timeout = '5s';

-- Solo sobre la funcion revisada. md5 del cuerpo sin retornos de carro: el vigente y el de este archivo.
DO $guarda$
DECLARE
  v_cuerpo text;
BEGIN
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_cuerpo
    FROM pg_catalog.pg_proc p
   WHERE p.oid = to_regprocedure('public.get_ranking_hiperlocal(uuid,text,double precision,double precision,integer,integer)');
  IF v_cuerpo IS DISTINCT FROM '5654eeca34075795f27c7c3430750ffd' AND v_cuerpo IS DISTINCT FROM '6f86d9fe3547a2412ae3531fb81801a1' THEN
    RAISE EXCEPTION 'get_ranking_hiperlocal no es la conocida (%): parte de su cuerpo vivo y rehaz esta migracion', coalesce(v_cuerpo, 'no existe');
  END IF;
END
$guarda$;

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
                 f.computed_at            ASC,
                 -- Todas las filas de una corrida llevan la misma hora: sin esto, dos que
                 -- empatan en todo cambian de lugar entre una visita y otra.
                 f.seller_id              ASC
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

-- CREATE OR REPLACE conserva los permisos: la llaman con sesion y sin ella.
DO $verifica$
DECLARE
  v_funcion oid := 'public.get_ranking_hiperlocal(uuid,text,double precision,double precision,integer,integer)'::regprocedure;
BEGIN
  IF NOT has_function_privilege('anon', v_funcion, 'EXECUTE') OR NOT has_function_privilege('authenticated', v_funcion, 'EXECUTE') THEN
    RAISE EXCEPTION 'permisos: get_ranking_hiperlocal no se puede llamar como anon o authenticated';
  END IF;
END
$verifica$;
