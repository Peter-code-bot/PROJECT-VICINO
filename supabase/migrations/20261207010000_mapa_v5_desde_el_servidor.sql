-- search_map_publications_v5: el mapa de cobertura, solo desde el servidor y
-- con quien mira.
--
-- POR QUE. Desde 20261206234000 los clientes ya no ejecutan v3 ni v4, y la
-- ruta del mapa (/api/publications/map/coverage) tiene que llamar con
-- service_role. Con service_role auth.uid() es NULL: v4 dejaria de aplicar los
-- bloqueos (user_blocks) y todos compartirian la clave de cursor de invitado.
-- v5 es el cuerpo de v4 (20261108210000) con tres cambios:
--   * quien mira llega en p_viewer, el usuario que la ruta verifico con
--     getUser, en lugar de auth.uid();
--   * se niega (42501) si el rol de la peticion no es service_role, y p_viewer
--     NULL es una peticion invalida (22023): el mapa es para quien tiene sesion;
--   * la clave del cursor dice 'contrato' v5, asi que un cursor de v4 cae como
--     caduco (22023, 409 en la ruta).
-- Todo lo demas (punto publico, rejilla de 2 o 3 decimales, filtros, bloqueos,
-- forma de la respuesta) es igual que en v4.
--
-- SOLO EL SERVIDOR. EXECUTE solo para service_role, y ademas la guarda del
-- cuerpo: aunque algun dia vuelva a tener EXECUTE para authenticated, un
-- cliente no puede elegir a quien representa. Es el patron de
-- admin_set_user_role_secure (20261011213000).
--
-- FRENO. Se detiene sin aplicar nada si v5 ya existe o si el cuerpo vivo de v4
-- no es el de 20261108210000 (md5 del cuerpo, sin \r): v5 se copia de el. v4 no
-- se toca.
--
-- ORDEN. Da igual el orden con el despliegue de la ruta: mientras v5 no exista,
-- la ruta cae a v2 con el cliente del visitante (~1 km, sin puntos exactos).
--
-- Reversion: docs/rollback/20261207010000_mapa_v5_desde_el_servidor_rollback.sql

-- FRENO: v5 no existe todavia y v4 tiene el cuerpo de 20261108210000, del que
-- se copia v5. Si no, se detiene sin aplicar nada.
DO $freno$
DECLARE v_n integer; v_md5 text; v_secdef boolean;
BEGIN
  SELECT count(*) INTO v_n FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'search_map_publications_v5';
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'search_map_publications_v5 ya existe (% definiciones)', v_n;
  END IF;
  SELECT count(*) INTO v_n FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'search_map_publications_v4';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'search_map_publications_v4: % definiciones, se esperaba 1', v_n;
  END IF;
  SELECT md5(replace(p.prosrc, chr(13) || chr(10), chr(10))), p.prosecdef INTO v_md5, v_secdef
    FROM pg_proc p WHERE p.oid = 'public.search_map_publications_v4(jsonb)'::regprocedure;
  IF v_md5 IS DISTINCT FROM 'b61bca5188f8db0e232c91b1bd1be7cd' THEN
    RAISE EXCEPTION 'search_map_publications_v4 no es la de 20261108210000 (md5 %): rehacer v5 sobre el cuerpo vivo', v_md5;
  END IF;
  IF NOT v_secdef THEN
    RAISE EXCEPTION 'search_map_publications_v4 ya no es SECURITY DEFINER';
  END IF;
END
$freno$;

CREATE FUNCTION public.search_map_publications_v5(p_request jsonb, p_viewer uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp SET statement_timeout = '4s'
AS $map$
DECLARE
  p_query jsonb; v_viewer uuid := p_viewer;
  v_w float8;v_s float8;v_e float8;v_n float8;
  v_center_lat float8;v_center_lng float8;v_coverage_lat float8;v_coverage_lng float8;
  v_radius integer;v_stride integer:=1;v_overview_stride integer:=1;v_mode text;v_tipo text;
  v_min numeric;v_max numeric;v_term text;v_categories text[];
  v_cell text;v_cursor jsonb;v_key text;v_time timestamptz;v_id uuid;
  v_normalized jsonb;v_result jsonb;v_action text;v_revision text;
  v_after_x integer;v_after_y integer;v_node_stride integer;v_node_x integer;v_node_y integer;
  -- Decimales de la rejilla APROXIMADA: 2 (~1 km, lo de hoy) o 3 (~110 m, PR #75).
  -- La pone la ruta segun VICINO_MAPA_RPC; quien llama directo y no la manda
  -- recibe 2, lo mas conservador. Las exactas no dependen de ella.
  v_decimales integer:=2;
BEGIN
  -- Solo el servidor (20261207010000): la ruta del mapa llama con service_role
  -- despues de verificar la sesion, y manda en p_viewer a quien mira, para los
  -- bloqueos y la clave del cursor. Ningun otro rol, aunque algun dia vuelva a
  -- tener EXECUTE: un cliente no elige a quien representa.
  IF coalesce((SELECT auth.role()), '') <> 'service_role' THEN
    RAISE EXCEPTION 'forbidden: requiere canal de servidor' USING ERRCODE='42501';
  END IF;
  IF p_viewer IS NULL THEN
    RAISE EXCEPTION 'Invalid coverage request' USING ERRCODE='22023';
  END IF;
  IF jsonb_typeof(p_request) IS DISTINCT FROM 'object' OR octet_length(p_request::text)>8192
    OR p_request-ARRAY['action','query','coverage_center','revision','cell_cursor','rejilla']<>'{}'::jsonb THEN
    RAISE EXCEPTION 'Invalid coverage request' USING ERRCODE='22023';
  END IF;
  v_action:=p_request->>'action';v_revision:=p_request->>'revision';p_query:=p_request->'query';
  IF v_action IS NULL OR v_action NOT IN ('overview','cells','listings','check')
    OR (p_request?'revision' AND jsonb_typeof(p_request->'revision') NOT IN ('string','null'))
    OR (v_revision IS NOT NULL AND v_revision!~'^[a-f0-9]{32}$') THEN
    RAISE EXCEPTION 'Invalid coverage request' USING ERRCODE='22023';
  END IF;
  IF p_request ? 'rejilla' THEN
    IF jsonb_typeof(p_request->'rejilla') IS DISTINCT FROM 'number' OR (p_request->>'rejilla') NOT IN ('2','3') THEN
      RAISE EXCEPTION 'Invalid coverage request' USING ERRCODE='22023';
    END IF;
    v_decimales:=(p_request->>'rejilla')::integer;
  END IF;
  IF p_request->'coverage_center' IS NOT NULL AND p_request->'coverage_center'<>'null'::jsonb THEN
    IF jsonb_typeof(p_request->'coverage_center')<>'object'
      OR (p_request->'coverage_center')-ARRAY['lat','lng']<>'{}'::jsonb
      OR jsonb_typeof(p_request->'coverage_center'->'lat') IS DISTINCT FROM 'number'
      OR jsonb_typeof(p_request->'coverage_center'->'lng') IS DISTINCT FROM 'number' THEN
      RAISE EXCEPTION 'Invalid coverage center' USING ERRCODE='22023';
    END IF;
    v_coverage_lat:=(p_request->'coverage_center'->>'lat')::float8;v_coverage_lng:=(p_request->'coverage_center'->>'lng')::float8;
    IF NOT(v_coverage_lat BETWEEN 14.5 AND 32.8 AND v_coverage_lng BETWEEN -118.5 AND -86.5) THEN
      RAISE EXCEPTION 'Invalid coverage center' USING ERRCODE='22023';
    END IF;
  END IF;
  IF v_action='cells' AND v_coverage_lat IS NULL THEN RAISE EXCEPTION 'Choose a local area' USING ERRCODE='22023';END IF;
  IF p_query IS NULL OR jsonb_typeof(p_query) <> 'object' OR octet_length(p_query::text) > 8192
     OR p_query - ARRAY['bounds','q','categories','tipo','price_min','price_max','mode','center','radius_meters','cell_id','cursor'] <> '{}'::jsonb
     OR jsonb_typeof(p_query->'bounds') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Invalid map query' USING ERRCODE='22023';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_each(p_query->'bounds') e
    WHERE e.key NOT IN ('west','south','east','north') OR jsonb_typeof(e.value) <> 'number')
    OR (SELECT count(*) FROM jsonb_object_keys(p_query->'bounds')) <> 4 THEN
    RAISE EXCEPTION 'Invalid map bounds' USING ERRCODE='22023';
  END IF;
  v_w := (p_query->'bounds'->>'west')::double precision;
  v_s := (p_query->'bounds'->>'south')::double precision;
  v_e := (p_query->'bounds'->>'east')::double precision;
  v_n := (p_query->'bounds'->>'north')::double precision;
  IF NOT (v_w >= -118.5 AND v_e <= -86.5 AND v_s >= 14.5 AND v_n <= 32.8 AND v_w < v_e AND v_s < v_n) THEN
    RAISE EXCEPTION 'Invalid map bounds' USING ERRCODE='22023';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_each(p_query) e WHERE
    (e.key IN ('q','mode') AND jsonb_typeof(e.value) <> 'string') OR
    (e.key IN ('tipo','cell_id') AND jsonb_typeof(e.value) NOT IN ('string','null')) OR
    (e.key IN ('price_min','price_max') AND jsonb_typeof(e.value) NOT IN ('number','null')) OR
    (e.key = 'radius_meters' AND jsonb_typeof(e.value) <> 'number') OR
    (e.key = 'categories' AND jsonb_typeof(e.value) <> 'array') OR
    (e.key IN ('center','cursor') AND jsonb_typeof(e.value) NOT IN ('object','null'))) THEN
    RAISE EXCEPTION 'Invalid map filters' USING ERRCODE='22023';
  END IF;
  v_mode := coalesce(p_query->>'mode','zone');
  v_tipo := p_query->>'tipo'; v_cell := p_query->>'cell_id';
  v_min := (p_query->>'price_min')::numeric; v_max := (p_query->>'price_max')::numeric;
  v_radius := coalesce((p_query->>'radius_meters')::numeric,10000)::integer;
  v_term := trim(coalesce(p_query->>'q',''));
  IF v_mode NOT IN ('zone','nearby') OR (v_tipo IS NOT NULL AND v_tipo NOT IN ('producto','servicio'))
    OR length(v_term)>120 OR v_radius<1000 OR v_radius>50000
    OR (p_query ? 'radius_meters' AND (p_query->>'radius_meters')::numeric <> v_radius)
    OR (v_min IS NOT NULL AND (v_min<0 OR v_min>99999999))
    OR (v_max IS NOT NULL AND (v_max<0 OR v_max>99999999)) OR v_min>v_max
    OR (v_cell IS NOT NULL AND (length(v_cell)>70 OR v_cell !~ '^cell:[1-9][0-9]*:-?[0-9]+:-?[0-9]+$')) THEN
    RAISE EXCEPTION 'Invalid map filters' USING ERRCODE='22023';
  END IF;
  IF p_query->'center' IS NOT NULL AND p_query->'center' <> 'null'::jsonb THEN
    IF (p_query->'center') - ARRAY['lat','lng'] <> '{}'::jsonb
      OR jsonb_typeof(p_query->'center'->'lat') IS DISTINCT FROM 'number'
      OR jsonb_typeof(p_query->'center'->'lng') IS DISTINCT FROM 'number' THEN
      RAISE EXCEPTION 'Invalid map center' USING ERRCODE='22023';
    END IF;
    v_center_lat := (p_query->'center'->>'lat')::double precision;
    v_center_lng := (p_query->'center'->>'lng')::double precision;
    IF NOT (v_center_lat BETWEEN -90 AND 90 AND v_center_lng BETWEEN -180 AND 180) THEN
      RAISE EXCEPTION 'Invalid map center' USING ERRCODE='22023';
    END IF;
  END IF;
  IF v_mode='nearby' AND (v_center_lat IS NULL OR v_center_lng IS NULL) THEN
    RAISE EXCEPTION 'Missing map center' USING ERRCODE='22023';
  END IF;
  IF v_mode='zone' THEN v_center_lat:=NULL; v_center_lng:=NULL; END IF;
  IF jsonb_array_length(coalesce(p_query->'categories','[]'::jsonb))>10
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(p_query->'categories','[]'::jsonb)) a WHERE jsonb_typeof(a)<>'string') THEN
    RAISE EXCEPTION 'Invalid map categories' USING ERRCODE='22023';
  END IF;
  SELECT coalesce(array_agg(DISTINCT value ORDER BY value),'{}'::text[]) INTO v_categories
    FROM jsonb_array_elements_text(coalesce(p_query->'categories','[]'::jsonb));
  IF EXISTS (SELECT 1 FROM unnest(v_categories) s WHERE NOT EXISTS (SELECT 1 FROM categories c WHERE c.slug=s)) THEN
    RAISE EXCEPTION 'Invalid map categories' USING ERRCODE='22023';
  END IF;
  -- 'projection' entra en la clave: un cursor emitido por v2 (otras unidades)
  -- no se puede reproducir aqui y cae como cursor caduco (22023 -> 409).
  -- 'contrato' y 'rejilla' hacen lo mismo con los de v3 y v4 y con los de la otra rejilla.
  v_normalized := jsonb_build_object('bounds',p_query->'bounds','q',v_term,'categories',v_categories,
    'tipo',v_tipo,'price_min',v_min,'price_max',v_max,'mode',v_mode,'radius_meters',v_radius,
    'center_lat',v_center_lat,'center_lng',v_center_lng,'coverage_center',p_request->'coverage_center','projection',2,'contrato','v5','rejilla',v_decimales);
  v_key := md5(v_normalized::text || coalesce(v_viewer::text,'guest'));

  -- Rejilla en MILESIMAS de grado (x1000): una unidad = celda de ~110 m.
  WHILE v_overview_stride<8192 AND (ceil((v_e-v_w)*1000/v_overview_stride)+2)*(ceil((v_n-v_s)*1000/v_overview_stride)+2)>300 LOOP
    v_overview_stride:=v_overview_stride*2;
  END LOOP;
  IF v_cell IS NOT NULL THEN
    IF split_part(v_cell,':',2)::numeric>8192 OR split_part(v_cell,':',3)::numeric NOT BETWEEN -118500 AND -1 OR split_part(v_cell,':',4)::numeric NOT BETWEEN 0 AND 32800 THEN RAISE EXCEPTION 'Invalid group' USING ERRCODE='22023';END IF;
    v_node_stride:=split_part(v_cell,':',2)::integer;v_node_x:=split_part(v_cell,':',3)::integer;v_node_y:=split_part(v_cell,':',4)::integer;
    IF v_node_stride>8192 OR (v_node_stride & (v_node_stride-1))<>0 THEN RAISE EXCEPTION 'Invalid group' USING ERRCODE='22023';END IF;
    -- El nodo tiene que caer dentro de Mexico EN LAS UNIDADES DE ESTA
    -- proyeccion y de su stride: un grupo emitido por v2 (centesimas, p. ej.
    -- cell:1:-9821:1904) es invalido aqui, no una lista vacia.
    IF v_node_x NOT BETWEEN floor(-118500.0/v_node_stride) AND floor(-86500.0/v_node_stride)
      OR v_node_y NOT BETWEEN floor(14500.0/v_node_stride) AND floor(32800.0/v_node_stride) THEN
      RAISE EXCEPTION 'Invalid group' USING ERRCODE='22023';
    END IF;
  END IF;
  v_cursor:=p_query->'cursor';
  IF v_cursor IS NOT NULL AND v_cursor<>'null'::jsonb THEN
    IF jsonb_typeof(v_cursor)<>'object' OR v_cursor-ARRAY['key','created_at','id']<>'{}'::jsonb
      OR jsonb_typeof(v_cursor->'id') IS DISTINCT FROM 'string' OR jsonb_typeof(v_cursor->'created_at') NOT IN ('string','null')
      OR NOT(v_cursor?'created_at') THEN RAISE EXCEPTION 'Invalid cursor' USING ERRCODE='22023';END IF;
    -- Un id o una fecha mal formados son un cursor invalido (22023 -> 409 en la
    -- ruta), no un error interno (22P02/22007 -> 503) como en v2.
    BEGIN
      v_time:=(v_cursor->>'created_at')::timestamptz;v_id:=(v_cursor->>'id')::uuid;
    EXCEPTION WHEN invalid_text_representation OR invalid_datetime_format OR datetime_field_overflow THEN
      RAISE EXCEPTION 'Invalid cursor' USING ERRCODE='22023';
    END;
  END IF;
  IF p_request->'cell_cursor' IS NOT NULL AND p_request->'cell_cursor'<>'null'::jsonb THEN
    IF jsonb_typeof(p_request->'cell_cursor')<>'object' OR (p_request->'cell_cursor')-ARRAY['x','y']<>'{}'::jsonb
      OR jsonb_typeof(p_request->'cell_cursor'->'x') IS DISTINCT FROM 'number' OR jsonb_typeof(p_request->'cell_cursor'->'y') IS DISTINCT FROM 'number' THEN
      RAISE EXCEPTION 'Invalid cell cursor' USING ERRCODE='22023';END IF;
    -- Limites de Mexico en milesimas: -118.5..-86.5 y 14.5..32.8.
    IF (p_request->'cell_cursor'->>'x')::numeric NOT BETWEEN -118500 AND -86500 OR (p_request->'cell_cursor'->>'y')::numeric NOT BETWEEN 14500 AND 32800 THEN RAISE EXCEPTION 'Invalid cell cursor' USING ERRCODE='22023';END IF;
    IF trunc((p_request->'cell_cursor'->>'x')::numeric)<>(p_request->'cell_cursor'->>'x')::numeric OR trunc((p_request->'cell_cursor'->>'y')::numeric)<>(p_request->'cell_cursor'->>'y')::numeric THEN RAISE EXCEPTION 'Invalid cell cursor' USING ERRCODE='22023';END IF;
    v_after_x:=(p_request->'cell_cursor'->>'x')::integer;v_after_y:=(p_request->'cell_cursor'->>'y')::integer;
    IF (p_request->'cell_cursor'->>'x')::numeric<>v_after_x OR (p_request->'cell_cursor'->>'y')::numeric<>v_after_y THEN
      RAISE EXCEPTION 'Invalid cell cursor' USING ERRCODE='22023';END IF;
  END IF;
  v_term:=translate(lower(v_term),'áàâäéèêëíìîïóòôöúùûüñç','aaaaeeeeiiiioooouuuunc');
  WITH eligible AS MATERIALIZED (
    SELECT ps.id,ps.creador_id,ps.titulo,ps.slug,ps.precio,ps.modo_precio::text,ps.tipo::text,
      ps.imagen_principal,ps.created_at,ps.ubicacion_precision AS precision,
      public.profile_public_name(pr.nombre, pr.es_vendedor, pr.seller_type, pr.nombre_negocio) AS vendedor_nombre,
      coalesce((SELECT c.slug FROM product_categories pc JOIN categories c ON c.id=pc.categoria_id
        WHERE pc.product_id=ps.id ORDER BY pc.is_primary DESC,c.slug LIMIT 1),ps.categoria) AS categoria,
      round(ST_X(pp.punto)::numeric*1000)::integer AS x, round(ST_Y(pp.punto)::numeric*1000)::integer AS y,
      ST_X(pp.punto) AS public_lng, ST_Y(pp.punto) AS public_lat,
      'cell:'||v_stride||':'||floor(round(ST_X(pp.punto)::numeric*1000)/v_stride)::text
        ||':'||floor(round(ST_Y(pp.punto)::numeric*1000)/v_stride)::text AS cell_id,
      count(*) OVER (PARTITION BY ps.creador_id,ST_X(pp.punto),ST_Y(pp.punto)) AS seller_listing_count
    FROM products_services ps JOIN profiles pr ON pr.id=ps.creador_id
    -- P: el punto exacto si el vendedor lo eligio y confirmo, si no la rejilla
    -- aproximada. TODO lo publico (celda, promedio, bounds, filtros) sale de P.
    -- OFFSET 0: una sola evaluacion por fila (la funcion no se inlinea y, sin
    -- la barrera, el planificador la repetiria en cada uso de pp.punto).
    CROSS JOIN LATERAL (SELECT public.ubicacion_publica_punto(ps.ubicacion_precision,ps.ubicacion_exacta,ps.ubicacion_geo,v_decimales) AS punto OFFSET 0) pp
    WHERE ps.estatus='disponible' AND ps.is_hidden=false AND pr.is_hidden=false
      AND ps.ubicacion_geo IS NOT NULL AND pp.punto IS NOT NULL
      -- Prefiltro con el indice GIST de ubicacion_geo, holgado 0.006 grados (P
      -- nunca se aleja mas de 0.005 del punto guardado); el filtro que manda es
      -- el de P de la linea siguiente, asi que el resultado solo depende de P.
      -- ST_Segmentize: como geography, el lado sur de un rectangulo ancho es un
      -- arco que se curva hacia el norte (con 20 grados de ancho, ~0.3 grados) y
      -- dejaba fuera puntos pegados al borde sur; con lados de 0.25 grados la
      -- curvatura es despreciable frente a la holgura.
      AND ps.ubicacion_geo && ST_Segmentize(ST_MakeEnvelope(v_w-0.006,v_s-0.006,v_e+0.006,v_n+0.006,4326),0.25)::geography
      AND pp.punto && ST_MakeEnvelope(v_w,v_s,v_e,v_n,4326)
      AND dentro_de_cobertura(ST_Y(pp.punto),ST_X(pp.punto))
      AND (v_viewer IS NULL OR NOT EXISTS (SELECT 1 FROM user_blocks ub
        WHERE (ub.blocker_id=v_viewer AND ub.blocked_id=ps.creador_id)
           OR (ub.blocked_id=v_viewer AND ub.blocker_id=ps.creador_id)))
      AND (v_coverage_lat IS NULL OR ST_DWithin(pp.punto::geography, ST_SetSRID(ST_MakePoint(v_coverage_lng,v_coverage_lat),4326)::geography,50000))
      AND (v_mode='zone' OR ST_DWithin(pp.punto::geography,
        ST_SetSRID(ST_MakePoint(v_center_lng,v_center_lat),4326)::geography,v_radius))
      AND (v_tipo IS NULL OR ps.tipo::text=v_tipo)
      AND (v_min IS NULL OR ps.precio>=v_min) AND (v_max IS NULL OR ps.precio<=v_max)
      AND (cardinality(v_categories)=0 OR EXISTS (SELECT 1 FROM product_categories pc
        JOIN categories c ON c.id=pc.categoria_id WHERE pc.product_id=ps.id AND c.slug=ANY(v_categories)))
      AND (v_term='' OR strpos(translate(lower(ps.titulo),'áàâäéèêëíìîïóòôöúùûüñç','aaaaeeeeiiiioooouuuunc'),v_term)>0
        OR strpos(translate(lower(coalesce(ps.descripcion,'')),'áàâäéèêëíìîïóòôöúùûüñç','aaaaeeeeiiiioooouuuunc'),v_term)>0
        OR strpos(translate(lower(public.profile_public_name(pr.nombre, pr.es_vendedor, pr.seller_type, pr.nombre_negocio)),'áàâäéèêëíìîïóòôöúùûüñç','aaaaeeeeiiiioooouuuunc'),v_term)>0)

  ), stamp AS (
    SELECT md5(v_key||coalesce(string_agg(md5(jsonb_build_array(id,creador_id,titulo,slug,precio,modo_precio,tipo,imagen_principal,created_at,vendedor_nombre,categoria,public_lat,public_lng,precision)::text),'' ORDER BY id),'')) AS revision FROM eligible
  ), cells AS MATERIALIZED (
    -- punto: solo cuando TODAS las publicaciones de la celda son exactas y
    -- comparten el mismo punto; si no, la celda se pinta en su nodo como hoy.
    SELECT x,y,count(*) AS count,count(DISTINCT creador_id) AS seller_count,
      CASE WHEN bool_and(precision='exacta') AND min(public_lng)=max(public_lng) AND min(public_lat)=max(public_lat)
        THEN jsonb_build_object('lat',min(public_lat),'lng',min(public_lng)) END AS punto
    FROM eligible GROUP BY x,y
  ), overview AS (
    SELECT 'cell:'||v_overview_stride||':'||floor(x::numeric/v_overview_stride)::text||':'||floor(y::numeric/v_overview_stride)::text AS id,
      avg(public_lat) AS public_lat,avg(public_lng) AS public_lng,count(*) AS count,count(DISTINCT creador_id) AS seller_count,
      CASE WHEN bool_and(precision='exacta') AND min(public_lng)=max(public_lng) AND min(public_lat)=max(public_lat) THEN 'exacta' END AS precision,
      jsonb_build_object('west',min(public_lng),'south',min(public_lat),'east',max(public_lng),'north',max(public_lat)) AS bounds
    FROM eligible GROUP BY floor(x::numeric/v_overview_stride),floor(y::numeric/v_overview_stride)
  ), cell_batch AS MATERIALIZED (
    SELECT * FROM cells WHERE v_action='cells' AND (v_after_x IS NULL OR (x,y)>(v_after_x,v_after_y)) ORDER BY x,y LIMIT 301
  ), cell_page AS MATERIALIZED (SELECT * FROM cell_batch ORDER BY x,y LIMIT 300),
  focused AS MATERIALIZED (
    SELECT * FROM eligible WHERE v_action='listings' AND (v_cell IS NULL OR (floor(x::numeric/v_node_stride)=v_node_x AND floor(y::numeric/v_node_stride)=v_node_y))
  ), batch AS MATERIALIZED (
    SELECT * FROM focused WHERE v_id IS NULL OR (v_time IS NULL AND created_at IS NULL AND id<v_id)
      OR (v_time IS NOT NULL AND (created_at<v_time OR(created_at=v_time AND id<v_id) OR created_at IS NULL))
    ORDER BY created_at DESC NULLS LAST,id DESC LIMIT 31
  ), page AS MATERIALIZED (SELECT * FROM batch ORDER BY created_at DESC NULLS LAST,id DESC LIMIT 30)
  SELECT jsonb_build_object('query_key',md5(v_key||coalesce(v_cell,'all')||stamp.revision),'projection_version',2,'revision',stamp.revision,'as_of',statement_timestamp(),
    'features',CASE WHEN v_action IN('overview','check') THEN coalesce((SELECT jsonb_agg(jsonb_strip_nulls(to_jsonb(o)) ORDER BY id) FROM overview o),'[]'::jsonb) ELSE '[]'::jsonb END,
    'cells',coalesce((SELECT jsonb_agg(jsonb_strip_nulls(to_jsonb(c)) ORDER BY x,y) FROM cell_page c),'[]'::jsonb),
    'next_cell_cursor',CASE WHEN(SELECT count(*) FROM cell_batch)>300 THEN (SELECT jsonb_build_object('x',x,'y',y) FROM cell_page ORDER BY x DESC,y DESC LIMIT 1) ELSE NULL END,
    'complete',v_action='cells' AND (SELECT count(*) FROM cell_batch)<=300,
    'total',(SELECT count(*) FROM eligible),'seller_total',(SELECT count(DISTINCT creador_id) FROM eligible),'list_total',(SELECT count(*) FROM focused),'list_seller_total',(SELECT count(DISTINCT creador_id) FROM focused),
    'listings',coalesce((SELECT jsonb_agg(jsonb_build_object('id',p.id,'creador_id',p.creador_id,'titulo',p.titulo,'slug',p.slug,'precio',p.precio,
      'modo_precio',p.modo_precio,'tipo',p.tipo,'imagen_principal',p.imagen_principal,'created_at',p.created_at,'vendedor_nombre',p.vendedor_nombre,
      'categoria',p.categoria,'cell_id',coalesce(v_cell,p.cell_id),'seller_listing_count',p.seller_listing_count) ORDER BY p.created_at DESC NULLS LAST,p.id DESC) FROM page p),'[]'::jsonb),
    'next_cursor',CASE WHEN(SELECT count(*) FROM batch)>30 THEN(SELECT jsonb_build_object('key',md5(v_key||coalesce(v_cell,'all')||stamp.revision),'created_at',created_at,'id',id)
      FROM page ORDER BY created_at ASC NULLS FIRST,id ASC LIMIT 1) ELSE NULL END) INTO v_result FROM stamp;
  IF v_action<>'check' AND v_revision IS NOT NULL AND v_revision<>v_result->>'revision' THEN RAISE EXCEPTION 'Stale coverage revision' USING ERRCODE='22023';END IF;
  IF v_id IS NOT NULL AND v_cursor->>'key' IS DISTINCT FROM v_result->>'query_key' THEN RAISE EXCEPTION 'Stale listing cursor' USING ERRCODE='22023';END IF;
  RETURN v_result;
END;
$map$;
REVOKE ALL ON FUNCTION public.search_map_publications_v5(jsonb, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.search_map_publications_v5(jsonb, uuid) TO service_role;
COMMENT ON FUNCTION public.search_map_publications_v5(jsonb, uuid) IS
  'GEO-PUB-EXACT: el contrato de v4 (punto publico autorizado: exacto si el vendedor lo eligio, si no la rejilla de 2 o 3 decimales) para la ruta del mapa. Solo la ejecuta service_role: p_viewer es quien mira (bloqueos y cursores) y la clave rejilla la pone el servidor (2 por defecto). cells[].punto y features[].precision solo para ubicaciones exactas. No devuelve ubicacion_geo.';

DO $verify$
DECLARE v_src text; v_secdef boolean; v_volatil "char";
BEGIN
  SELECT replace(p.prosrc, chr(13) || chr(10), chr(10)), p.prosecdef, p.provolatile
    INTO v_src, v_secdef, v_volatil
    FROM pg_proc p WHERE p.oid = 'public.search_map_publications_v5(jsonb, uuid)'::regprocedure;
  IF md5(v_src) IS DISTINCT FROM '4f974dba122f77b1e7bab06091342d68' THEN
    RAISE EXCEPTION 'search_map_publications_v5 no quedo con el cuerpo de esta migracion (md5 %)', md5(v_src);
  END IF;
  IF NOT v_secdef OR v_volatil <> 's' THEN
    RAISE EXCEPTION 'search_map_publications_v5 tiene que ser STABLE SECURITY DEFINER';
  END IF;
  IF has_function_privilege('public', 'public.search_map_publications_v5(jsonb, uuid)'::regprocedure, 'EXECUTE')
     OR has_function_privilege('anon', 'public.search_map_publications_v5(jsonb, uuid)'::regprocedure, 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.search_map_publications_v5(jsonb, uuid)'::regprocedure, 'EXECUTE') THEN
    RAISE EXCEPTION 'search_map_publications_v5 quedo abierta a un cliente';
  END IF;
  IF NOT has_function_privilege('service_role', 'public.search_map_publications_v5(jsonb, uuid)'::regprocedure, 'EXECUTE') THEN
    RAISE EXCEPTION 'service_role no puede ejecutar search_map_publications_v5';
  END IF;
  -- v4 sigue igual.
  SELECT replace(p.prosrc, chr(13) || chr(10), chr(10)) INTO v_src
    FROM pg_proc p WHERE p.oid = 'public.search_map_publications_v4(jsonb)'::regprocedure;
  IF md5(v_src) IS DISTINCT FROM 'b61bca5188f8db0e232c91b1bd1be7cd' THEN
    RAISE EXCEPTION 'search_map_publications_v4 cambio (md5 %)', md5(v_src);
  END IF;
END
$verify$;

NOTIFY pgrst, 'reload schema';
