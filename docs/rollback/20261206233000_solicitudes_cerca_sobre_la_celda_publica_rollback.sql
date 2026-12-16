-- Reversion de 20261206233000_solicitudes_cerca_sobre_la_celda_publica.sql
--
-- Devuelve feed_nearby_requests, feed_nearby_requests_v2 y
-- nearby_request_categories a la definicion que el freno de la migracion
-- comprobo viva: la vieja es la de 20260912110000 con el nombre publico que le
-- puso 20261003213000 (profile_public_name); las otras dos, las de
-- 20261014054632. Y devuelve EXECUTE a anon en la vieja. OJO: eso vuelve a exponer el punto del comprador a
-- traves de la distancia y el radio. Usar solo si el cambio rompe algo y
-- mientras se arregla.
--
-- El indice idx_purchase_requests_celda_geog se deja: no estorba.

CREATE OR REPLACE FUNCTION public.feed_nearby_requests(
  user_lat double precision,
  user_lng double precision,
  radius_meters integer DEFAULT 25000,
  cursor_time timestamp with time zone DEFAULT NULL::timestamp with time zone,
  result_limit integer DEFAULT 50,
  cat_slug text DEFAULT NULL::text
)
RETURNS TABLE(
  id uuid, buyer_id uuid, title character varying, description text,
  budget_estimated numeric, image_url text, status request_status,
  expires_at timestamp with time zone, created_at timestamp with time zone,
  distance_meters integer, buyer_profile jsonb, categories jsonb,
  response_count bigint
)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  WITH snapped AS (
    SELECT ROUND(user_lat::numeric, 3)::FLOAT AS s_lat,
           ROUND(user_lng::numeric, 3)::FLOAT AS s_lng,
           LEAST(GREATEST((CEIL(radius_meters::FLOAT / 100) * 100 + 100)::INT, 1000), 50000) AS s_radius,
           (SELECT auth.uid()) AS viewer
  )
  SELECT pr.id, pr.buyer_id, pr.title, pr.description, pr.budget_estimated, pr.image_url,
    pr.status, pr.expires_at, pr.created_at,
    -- R-04: agrupada a 100 m, igual que search_nearby_products_v4. La
    -- distancia exacta al metro contra la ubicacion cruda permitia triangular
    -- la casa del comprador con tres consultas anonimas.
    (CEIL(ST_Distance(pr.ubicacion_geo, ST_MakePoint(s.s_lng, s.s_lat)::geography) / 100) * 100)::INT AS distance_meters,
    jsonb_build_object('nombre', public.profile_public_name(bp.nombre, bp.es_vendedor, bp.seller_type, bp.nombre_negocio), 'avatar_url', bp.foto) AS buyer_profile,
    COALESCE((SELECT jsonb_agg(jsonb_build_object('slug', c.slug, 'nombre', c.nombre))
      FROM purchase_request_categories prc JOIN categories c ON c.id = prc.categoria_id
      WHERE prc.request_id = pr.id), '[]'::jsonb) AS categories,
    (SELECT COUNT(*) FROM request_responses rr WHERE rr.request_id = pr.id) AS response_count
  FROM purchase_requests pr
  CROSS JOIN snapped s
  JOIN profiles bp ON bp.id = pr.buyer_id
  WHERE pr.status = 'open' AND pr.expires_at > NOW() AND pr.ubicacion_geo IS NOT NULL
    -- Persona suspendida desde el panel: sus solicitudes salen del feed.
    AND bp.is_hidden = FALSE
    AND ST_DWithin(pr.ubicacion_geo, ST_MakePoint(s.s_lng, s.s_lat)::geography, s.s_radius)
    AND (cursor_time IS NULL OR pr.created_at < cursor_time)
    AND (cat_slug IS NULL OR EXISTS (SELECT 1 FROM purchase_request_categories prc2
      JOIN categories c2 ON c2.id = prc2.categoria_id
      WHERE prc2.request_id = pr.id AND c2.slug = cat_slug))
    -- Bloqueo en cualquiera de los dos sentidos. Esta funcion es SECURITY
    -- DEFINER, asi que aqui el NOT EXISTS SI ve las dos direcciones (a
    -- diferencia de las policies, ver 20260912100000). Para anon, viewer es
    -- NULL y no hay nada que filtrar.
    AND (s.viewer IS NULL OR NOT EXISTS (
          SELECT 1 FROM user_blocks ub
          WHERE (ub.blocker_id = s.viewer AND ub.blocked_id = pr.buyer_id)
             OR (ub.blocker_id = pr.buyer_id AND ub.blocked_id = s.viewer)))
  ORDER BY pr.created_at DESC
  LIMIT LEAST(GREATEST(result_limit, 1), 100);
$function$;

CREATE OR REPLACE FUNCTION public.feed_nearby_requests_v2(
  user_lat double precision, user_lng double precision,
  radius_meters integer DEFAULT 25000, cursor_time timestamptz DEFAULT NULL,
  cursor_id uuid DEFAULT NULL, result_limit integer DEFAULT 12, cat_slug text DEFAULT NULL
)
RETURNS TABLE(
  id uuid, buyer_id uuid, title varchar, description text,
  budget_estimated numeric, image_url text, status public.request_status,
  expires_at timestamptz, created_at timestamptz, distance_meters integer,
  buyer_profile jsonb, categories jsonb, response_count bigint
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $function$
  WITH snapped AS (
    SELECT round(user_lat::numeric,3)::float8 AS lat,
           round(user_lng::numeric,3)::float8 AS lng,
           least(greatest((ceil(coalesce(radius_meters,25000)::float8/100)*100+100)::integer,1000),50000) AS radius,
           (SELECT auth.uid()) AS viewer
    WHERE user_lat BETWEEN -90 AND 90 AND user_lng BETWEEN -180 AND 180 AND (SELECT auth.uid()) IS NOT NULL
  )
  SELECT r.id,r.buyer_id,r.title,r.description,r.budget_estimated,r.image_url,
    r.status,r.expires_at,r.created_at,
    (ceil(public.ST_Distance(r.ubicacion_geo,public.ST_MakePoint(s.lng,s.lat)::public.geography)/100)*100)::integer,
    jsonb_build_object('nombre',p.nombre,'avatar_url',p.foto),
    coalesce((SELECT jsonb_agg(jsonb_build_object('slug',c.slug,'nombre',c.nombre) ORDER BY c.slug,c.id)
      FROM public.purchase_request_categories rc JOIN public.categories c ON c.id=rc.categoria_id
      WHERE rc.request_id=r.id),'[]'::jsonb),
    (SELECT count(*) FROM public.request_responses rr WHERE rr.request_id=r.id)
  FROM public.purchase_requests r JOIN public.profiles p ON p.id=r.buyer_id
  CROSS JOIN snapped s
  WHERE r.status='open' AND r.expires_at>now() AND r.created_at IS NOT NULL AND r.created_at<=now()
    AND r.ubicacion_geo IS NOT NULL AND p.is_hidden=false
    AND public.ST_DWithin(r.ubicacion_geo,public.ST_MakePoint(s.lng,s.lat)::public.geography,s.radius)
    AND (cursor_time IS NULL OR (cursor_id IS NOT NULL AND (r.created_at,r.id)<(cursor_time,cursor_id)))
    AND (cat_slug IS NULL OR EXISTS(SELECT 1 FROM public.purchase_request_categories rc
      JOIN public.categories c ON c.id=rc.categoria_id WHERE rc.request_id=r.id AND c.slug=cat_slug))
    AND (s.viewer IS NULL OR NOT EXISTS(SELECT 1 FROM public.user_blocks b
      WHERE (b.blocker_id=s.viewer AND b.blocked_id=r.buyer_id)
         OR (b.blocker_id=r.buyer_id AND b.blocked_id=s.viewer)))
  ORDER BY r.created_at DESC,r.id DESC
  LIMIT greatest(1,least(coalesce(result_limit,12),50));
$function$;

CREATE OR REPLACE FUNCTION public.nearby_request_categories(
  user_lat double precision,user_lng double precision,radius_meters integer DEFAULT 25000
)
RETURNS TABLE(slug text,nombre text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $function$
  WITH snapped AS (
    SELECT round(user_lat::numeric,3)::float8 AS lat,round(user_lng::numeric,3)::float8 AS lng,
      least(greatest((ceil(coalesce(radius_meters,25000)::float8/100)*100+100)::integer,1000),50000) AS radius,
      (SELECT auth.uid()) AS viewer
    WHERE user_lat BETWEEN -90 AND 90 AND user_lng BETWEEN -180 AND 180 AND (SELECT auth.uid()) IS NOT NULL
  )
  SELECT c.slug::text,c.nombre::text FROM public.categories c
  WHERE EXISTS (
    SELECT 1 FROM public.purchase_request_categories rc
    JOIN public.purchase_requests r ON r.id=rc.request_id
    JOIN public.profiles p ON p.id=r.buyer_id CROSS JOIN snapped s
    WHERE rc.categoria_id=c.id AND r.status='open' AND r.expires_at>now()
      AND r.created_at IS NOT NULL AND r.created_at<=now() AND r.ubicacion_geo IS NOT NULL AND p.is_hidden=false
      AND public.ST_DWithin(r.ubicacion_geo,public.ST_MakePoint(s.lng,s.lat)::public.geography,s.radius)
      AND (s.viewer IS NULL OR NOT EXISTS(SELECT 1 FROM public.user_blocks b
        WHERE (b.blocker_id=s.viewer AND b.blocked_id=r.buyer_id)
           OR (b.blocker_id=r.buyer_id AND b.blocked_id=s.viewer)))
  ) ORDER BY c.nombre,c.slug;
$function$;

GRANT EXECUTE ON FUNCTION public.feed_nearby_requests(double precision, double precision, integer, timestamp with time zone, integer, text) TO anon;
NOTIFY pgrst, 'reload schema';
