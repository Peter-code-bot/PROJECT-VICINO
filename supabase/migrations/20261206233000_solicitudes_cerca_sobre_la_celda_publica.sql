-- Las solicitudes cercanas dejan de calcular sobre el punto PRIVADO del
-- comprador.
--
-- QUE CAMBIA. feed_nearby_requests, feed_nearby_requests_v2 y
-- nearby_request_categories calculaban la distancia y el filtro de radio sobre
-- purchase_requests.ubicacion_geo: el punto donde el comprador quiere recibir
-- la cosa, que suele ser su casa. Desde aqui calculan sobre la celda publica de
-- ~1 km de ese punto, la misma rejilla de 2 decimales que
-- products_services.ubicacion_mapa y que "Cerca de ti" (20261206230000).
--
-- La garantia es la de 20261206230000: todo lo que devuelven (filas,
-- distancia, orden, categorias) depende solo de la celda y de los argumentos,
-- asi que ninguna cantidad de consultas revela algo mas fino que la celda. La
-- distancia sigue agrupada a 100 m, ahora medida a la celda.
--
-- La celda se calcula en linea, sin columna nueva: no cambian las firmas, los
-- tipos generados ni las policies. Es CREATE OR REPLACE sobre la definicion
-- viva, asi que se conservan los privilegios, salvo el cambio de abajo.
--
-- ANON. feed_nearby_requests, la version vieja, ya no la llama ningun cliente:
-- la web usa feed_nearby_requests_v2, y la app nativa carga la web
-- (capacitor.config: server.url). Seguia abierta a anon. Aqui se le quita,
-- igual que a la v2 y a nearby_request_categories, que nacieron solo para
-- authenticated.
--
-- FRENO. Antes de tocar nada, la migracion comprueba que el cuerpo vivo de las
-- tres es el que se reviso (md5 del cuerpo, sin \r). Si alguien las cambio
-- desde el panel, se detiene sin aplicar nada y hay que rehacer el cambio sobre
-- la definicion viva. La vieja parte de su cuerpo vivo, que no es el de
-- 20260912110000: 20261003213000 le cambio en vivo el nombre del comprador por
-- profile_public_name(...), y eso se conserva aqui y en la reversion.
--
-- QUE NOTA EL USUARIO. La tarjeta de solicitud pinta "Aprox. <distancia>", y
-- esa distancia ahora se mide a la celda: puede moverse hasta ~0.8 km respecto
-- de la de antes. Cerca del borde del radio, una solicitud puede entrar o salir
-- por esa misma diferencia, en el feed y en las categorias.
--
-- Reversion: docs/rollback/20261206233000_solicitudes_cerca_sobre_la_celda_publica_rollback.sql

SET LOCAL lock_timeout = '5s';

-- FRENO: los tres cuerpos vivos tienen que ser los revisados. Si alguien los
-- cambio desde el panel, aqui se detiene sin aplicar nada.
DO $freno$
DECLARE v record; v_n integer; v_md5 text; v_secdef boolean;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('feed_nearby_requests', 'c4e41356f40858bab8b6db558e8fcb9b'),
      ('feed_nearby_requests_v2', '36088591f9f5e26d89a07a67a482143f'),
      ('nearby_request_categories', '5f423881d6eb6881547e1a78873df255')
    ) t(fn, esperado)
  LOOP
    SELECT count(*), max(md5(replace(p.prosrc, chr(13) || chr(10), chr(10)))), bool_and(p.prosecdef)
      INTO v_n, v_md5, v_secdef
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname = v.fn;
    IF v_n <> 1 THEN
      RAISE EXCEPTION '%: hay % definiciones y se esperaba una. No se aplica nada.', v.fn, v_n;
    END IF;
    IF v_md5 IS DISTINCT FROM v.esperado THEN
      RAISE EXCEPTION '%: el cuerpo vivo no es el revisado (md5 %, se esperaba %). No se aplica nada: hay que rehacer el cambio sobre la definicion viva.', v.fn, v_md5, v.esperado;
    END IF;
    IF NOT v_secdef THEN
      RAISE EXCEPTION '%: dejo de ser SECURITY DEFINER. No se aplica nada.', v.fn;
    END IF;
  END LOOP;
END
$freno$;

-- 1/3 El feed viejo de solicitudes.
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
    (CEIL(ST_Distance(public.ST_SetSRID(public.ST_MakePoint(round(public.ST_X(pr.ubicacion_geo::public.geometry)::numeric, 2)::float8, round(public.ST_Y(pr.ubicacion_geo::public.geometry)::numeric, 2)::float8), 4326)::public.geography, ST_MakePoint(s.s_lng, s.s_lat)::geography) / 100) * 100)::INT AS distance_meters,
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
    AND ST_DWithin(public.ST_SetSRID(public.ST_MakePoint(round(public.ST_X(pr.ubicacion_geo::public.geometry)::numeric, 2)::float8, round(public.ST_Y(pr.ubicacion_geo::public.geometry)::numeric, 2)::float8), 4326)::public.geography, ST_MakePoint(s.s_lng, s.s_lat)::geography, s.s_radius)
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

-- 2/3 El feed de solicitudes que usa la app.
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
    (ceil(public.ST_Distance(public.ST_SetSRID(public.ST_MakePoint(round(public.ST_X(r.ubicacion_geo::public.geometry)::numeric, 2)::float8, round(public.ST_Y(r.ubicacion_geo::public.geometry)::numeric, 2)::float8), 4326)::public.geography,public.ST_MakePoint(s.lng,s.lat)::public.geography)/100)*100)::integer,
    jsonb_build_object('nombre',p.nombre,'avatar_url',p.foto),
    coalesce((SELECT jsonb_agg(jsonb_build_object('slug',c.slug,'nombre',c.nombre) ORDER BY c.slug,c.id)
      FROM public.purchase_request_categories rc JOIN public.categories c ON c.id=rc.categoria_id
      WHERE rc.request_id=r.id),'[]'::jsonb),
    (SELECT count(*) FROM public.request_responses rr WHERE rr.request_id=r.id)
  FROM public.purchase_requests r JOIN public.profiles p ON p.id=r.buyer_id
  CROSS JOIN snapped s
  WHERE r.status='open' AND r.expires_at>now() AND r.created_at IS NOT NULL AND r.created_at<=now()
    AND r.ubicacion_geo IS NOT NULL AND p.is_hidden=false
    AND public.ST_DWithin(public.ST_SetSRID(public.ST_MakePoint(round(public.ST_X(r.ubicacion_geo::public.geometry)::numeric, 2)::float8, round(public.ST_Y(r.ubicacion_geo::public.geometry)::numeric, 2)::float8), 4326)::public.geography,public.ST_MakePoint(s.lng,s.lat)::public.geography,s.radius)
    AND (cursor_time IS NULL OR (cursor_id IS NOT NULL AND (r.created_at,r.id)<(cursor_time,cursor_id)))
    AND (cat_slug IS NULL OR EXISTS(SELECT 1 FROM public.purchase_request_categories rc
      JOIN public.categories c ON c.id=rc.categoria_id WHERE rc.request_id=r.id AND c.slug=cat_slug))
    AND (s.viewer IS NULL OR NOT EXISTS(SELECT 1 FROM public.user_blocks b
      WHERE (b.blocker_id=s.viewer AND b.blocked_id=r.buyer_id)
         OR (b.blocker_id=r.buyer_id AND b.blocked_id=s.viewer)))
  ORDER BY r.created_at DESC,r.id DESC
  LIMIT greatest(1,least(coalesce(result_limit,12),50));
$function$;

-- 3/3 Las categorias con solicitudes en la zona.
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
      AND public.ST_DWithin(public.ST_SetSRID(public.ST_MakePoint(round(public.ST_X(r.ubicacion_geo::public.geometry)::numeric, 2)::float8, round(public.ST_Y(r.ubicacion_geo::public.geometry)::numeric, 2)::float8), 4326)::public.geography,public.ST_MakePoint(s.lng,s.lat)::public.geography,s.radius)
      AND (s.viewer IS NULL OR NOT EXISTS(SELECT 1 FROM public.user_blocks b
        WHERE (b.blocker_id=s.viewer AND b.blocked_id=r.buyer_id)
           OR (b.blocker_id=r.buyer_id AND b.blocked_id=s.viewer)))
  ) ORDER BY c.nombre,c.slug;
$function$;

-- La vieja ya no la llama ningun cliente (la web usa la v2 y la app nativa carga
-- la web). Se cierra a anon, como nacieron la v2 y nearby_request_categories.
REVOKE EXECUTE ON FUNCTION public.feed_nearby_requests(double precision, double precision, integer, timestamp with time zone, integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.feed_nearby_requests(double precision, double precision, integer, timestamp with time zone, integer, text) TO authenticated, service_role;

-- La celda es una expresion: GiST de expresion sobre las solicitudes abiertas,
-- con el mismo predicado que filtran las tres funciones.
CREATE INDEX IF NOT EXISTS idx_purchase_requests_celda_geog
  ON public.purchase_requests
  USING gist ((public.ST_SetSRID(public.ST_MakePoint(round(public.ST_X(ubicacion_geo::public.geometry)::numeric, 2)::float8, round(public.ST_Y(ubicacion_geo::public.geometry)::numeric, 2)::float8), 4326)::public.geography))
  WHERE status = 'open' AND ubicacion_geo IS NOT NULL;

-- Comprobacion final: una definicion por funcion; cada mencion del punto privado
-- es o el IS NOT NULL o la entrada de la celda; nada abierto a anon; las tres
-- siguen para authenticated; el indice existe.
DO $verify$
DECLARE v_fn text; v_n integer; v_src text; v_oid oid; v_total integer; v_celda integer; v_nulos integer;
BEGIN
  FOREACH v_fn IN ARRAY ARRAY['feed_nearby_requests', 'feed_nearby_requests_v2', 'nearby_request_categories'] LOOP
    SELECT count(*), max(p.prosrc), (array_agg(p.oid))[1] INTO v_n, v_src, v_oid
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname = v_fn;
    IF v_n <> 1 THEN RAISE EXCEPTION '% quedo duplicada o ausente (% definiciones)', v_fn, v_n; END IF;
    v_total := (length(v_src) - length(replace(v_src, 'ubicacion_geo', ''))) / length('ubicacion_geo');
    v_celda := (length(v_src) - length(replace(v_src, 'ubicacion_geo::public.geometry)::numeric, 2)', ''))) / length('ubicacion_geo::public.geometry)::numeric, 2)');
    v_nulos := (length(v_src) - length(replace(v_src, 'ubicacion_geo IS NOT NULL', ''))) / length('ubicacion_geo IS NOT NULL');
    IF v_celda = 0 OR v_total <> v_celda + v_nulos THEN
      RAISE EXCEPTION '% sigue leyendo el punto privado fuera de la celda publica', v_fn;
    END IF;
    IF has_function_privilege('anon', v_oid, 'EXECUTE') THEN
      RAISE EXCEPTION '% sigue abierta a anon', v_fn;
    END IF;
    IF NOT has_function_privilege('authenticated', v_oid, 'EXECUTE') THEN
      RAISE EXCEPTION '% ya no se puede llamar como authenticated', v_fn;
    END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'idx_purchase_requests_celda_geog') THEN
    RAISE EXCEPTION 'falta idx_purchase_requests_celda_geog';
  END IF;
END
$verify$;

-- El indice de expresion nace sin estadisticas.
ANALYZE public.purchase_requests;
NOTIFY pgrst, 'reload schema';
