-- Una cuenta publica hasta 30 solicitudes por minuto.
--
-- Es el tope que ya lleva la app (writeRateLimit), contado tambien en create_purchase_request_v2, como en los mensajes
-- (20261214004500). Repetir una operacion que ya quedo no cuenta: contesta su mismo id, tambien con el tope lleno. Un intento
-- rechazado tampoco.
--
-- ORDEN CON LA WEB: ninguno. La de hoy, con PT429, contesta «No pudimos confirmar la publicacion. Reintenta para comprobar la misma
-- solicitud», guarda lo escrito, y al reintentar despues del minuto se publica. La nueva dice que hay que esperar.
--
-- Que NO cambia: lo demas de la funcion, sus permisos, ni ninguna fila.
--
-- FRENO. La funcion tiene que ser la de 20261014054632 (md5 de su cuerpo sin retornos de carro) o la de este archivo.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261231007200_ritmo_al_publicar_solicitudes_rollback.sql
-- Prueba: scripts/test-ritmo-al-publicar-solicitudes-sql.ts

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v_cuerpo text;
BEGIN
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_cuerpo FROM pg_catalog.pg_proc p
   WHERE p.oid = to_regprocedure('vicino_guard.create_purchase_request_v2(uuid,text,float8,float8,text[],text,numeric,text,integer)');
  IF v_cuerpo IS NULL OR v_cuerpo NOT IN ('0f345d7f2dc1cc947f10cf26cb25e062', '9d8b0b9ddcdc33e372a97753e8bf815d') THEN
    RAISE EXCEPTION 'solicitudes: la funcion que las publica no es la revisada (%). No se aplica nada.', coalesce(v_cuerpo, 'no existe');
  END IF;
END
$freno$;

-- Para contar las de una cuenta sin recorrer la tabla.
CREATE INDEX IF NOT EXISTS idx_request_creation_operations_cuenta
  ON vicino_guard.request_creation_operations (buyer_id, created_at);

CREATE OR REPLACE FUNCTION vicino_guard.create_purchase_request_v2(
  operation_id uuid,request_title text,request_lat float8,request_lng float8,
  category_slugs text[],request_description text DEFAULT NULL,
  request_budget numeric DEFAULT NULL,request_image_url text DEFAULT NULL,expiry_hours integer DEFAULT 72
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  viewer uuid := auth.uid();
  normalized_slugs text[];
  category_ids uuid[];
  fingerprint text;
  receipt vicino_guard.request_creation_operations%ROWTYPE;
BEGIN
  IF viewer IS NULL THEN
    RAISE EXCEPTION 'Inicia sesion para publicar' USING ERRCODE='42501';
  END IF;
  IF operation_id IS NULL OR request_title IS NULL OR char_length(btrim(request_title)) NOT BETWEEN 3 AND 100
    OR coalesce(char_length(request_description),0)>2000
    OR request_lat IS NULL OR request_lng IS NULL OR NOT(request_lat BETWEEN -90 AND 90 AND request_lng BETWEEN -180 AND 180)
    OR expiry_hours IS NULL OR expiry_hours NOT IN(24,72,168)
    OR (request_budget IS NOT NULL AND NOT(request_budget BETWEEN 0 AND 99999999.99))
    OR (request_image_url IS NOT NULL AND (char_length(request_image_url)>2048 OR request_image_url !~ '^https://'))
    OR category_slugs IS NULL OR cardinality(category_slugs) NOT BETWEEN 1 AND 3
    OR EXISTS(SELECT 1 FROM unnest(category_slugs) AS c(slug) WHERE c.slug IS NULL OR c.slug='') THEN
    RAISE EXCEPTION 'Solicitud invalida' USING ERRCODE='22023';
  END IF;
  SELECT array_agg(DISTINCT c.slug ORDER BY c.slug) INTO normalized_slugs FROM unnest(category_slugs) AS c(slug);
  IF cardinality(normalized_slugs)<>cardinality(category_slugs) THEN
    RAISE EXCEPTION 'Categorias invalidas' USING ERRCODE='22023';
  END IF;
  fingerprint := md5(jsonb_build_array(btrim(request_title),nullif(btrim(request_description),''),request_budget,
    request_image_url,request_lat,request_lng,expiry_hours,normalized_slugs)::text);
  -- Serialize two deliveries of the same operation before checking its receipt.
  PERFORM pg_advisory_xact_lock(hashtextextended(operation_id::text,0));
  SELECT * INTO receipt FROM vicino_guard.request_creation_operations o WHERE o.operation_id=create_purchase_request_v2.operation_id;
  IF FOUND THEN
    IF receipt.buyer_id<>viewer OR receipt.payload_hash<>fingerprint
      OR NOT EXISTS(SELECT 1 FROM public.purchase_requests r WHERE r.id=operation_id AND r.buyer_id=viewer) THEN
      RAISE EXCEPTION 'No se puede repetir esta operacion' USING ERRCODE='22023';
    END IF;
    RETURN operation_id;
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=viewer AND p.is_hidden=false) THEN
    RAISE EXCEPTION 'Tu cuenta no puede publicar' USING ERRCODE='42501';
  END IF;
  SELECT array_agg(c.id ORDER BY c.slug) INTO category_ids FROM public.categories c WHERE c.slug=ANY(normalized_slugs) AND c.activo=true;
  IF coalesce(cardinality(category_ids),0)<>cardinality(normalized_slugs) THEN
    RAISE EXCEPTION 'Categorias invalidas' USING ERRCODE='22023';
  END IF;
  -- Hasta 30 solicitudes nuevas por minuto y cuenta, lo mismo que la app. Se cuentan las ya publicadas: un reintento de la misma
  -- operacion ya contesto arriba, y lo que se rechaza no gasta. Una detras de otra por cuenta, para que dos a la vez se vean.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('solicitudes:ritmo:' || viewer::text, 0));
  IF (SELECT count(*) FROM vicino_guard.request_creation_operations o
       WHERE o.buyer_id = viewer AND o.created_at > pg_catalog.now() - interval '1 minute') >= 30 THEN
    RAISE EXCEPTION 'Publicaste muchas solicitudes seguidas. Espera un minuto e intenta de nuevo.' USING ERRCODE='PT429';
  END IF;
  -- Existing coverage trigger remains authoritative and can reject this INSERT.
  INSERT INTO public.purchase_requests(id,buyer_id,title,description,budget_estimated,image_url,ubicacion_geo,expires_at)
    VALUES(operation_id,viewer,btrim(request_title),nullif(btrim(request_description),''),request_budget,request_image_url,
      public.ST_SetSRID(public.ST_MakePoint(request_lng,request_lat),4326)::public.geography,
      now()+make_interval(hours=>expiry_hours));
  INSERT INTO public.purchase_request_categories(request_id,categoria_id)
    SELECT operation_id,c.id FROM unnest(category_ids) AS c(id);
  INSERT INTO vicino_guard.request_creation_operations(operation_id,buyer_id,payload_hash)
    VALUES(operation_id,viewer,fingerprint);
  RETURN operation_id;
END;
$function$;

DO $despues$
DECLARE
  v_cuerpo text;
BEGIN
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_cuerpo FROM pg_catalog.pg_proc p
   WHERE p.oid = to_regprocedure('vicino_guard.create_purchase_request_v2(uuid,text,float8,float8,text[],text,numeric,text,integer)');
  IF v_cuerpo IS NULL OR v_cuerpo NOT IN ('9d8b0b9ddcdc33e372a97753e8bf815d') THEN
    RAISE EXCEPTION 'solicitudes: la funcion no quedo como se esperaba (%). No se aplica nada.', coalesce(v_cuerpo, 'no existe');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                  WHERE p.oid = 'vicino_guard.create_purchase_request_v2(uuid,text,float8,float8,text[],text,numeric,text,integer)'::regprocedure
                    AND p.prosecdef AND p.provolatile = 'v'
                    AND has_function_privilege('authenticated', p.oid, 'EXECUTE') AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')) THEN
    RAISE EXCEPTION 'solicitudes: los permisos de la funcion no son los de antes. No se aplica nada.';
  END IF;
END
$despues$;
