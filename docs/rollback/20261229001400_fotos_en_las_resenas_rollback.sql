-- Reversión de 20261229001400_fotos_en_las_resenas.sql.
-- La web puede quedarse: sin `fotos`, la publicación enseña las reseñas sin sus fotos. No toca filas.
-- Se corre entera, a mano, como postgres. Se puede correr dos veces.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v_md5 text := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
                  WHERE p.oid = to_regprocedure('public.leer_resenas_local(uuid,integer,integer)'));
BEGIN
  IF v_md5 IS NULL OR v_md5 NOT IN ('6f012871725bdda88d6ab2778acecd93', 'a06e9fa65ff02449b4d91fbcb1bc5da2') THEN
    RAISE EXCEPTION 'FRENO: leer_resenas_local cambió después (md5 %). Revierte antes la que la cambió.',
      coalesce(v_md5, 'no existe');
  END IF;
END
$freno$;

-- El cuerpo de 20261023010000.
CREATE OR REPLACE FUNCTION public.leer_resenas_local(p_reviewed_id uuid,p_offset integer DEFAULT 0,p_limit integer DEFAULT 20)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 IF p_reviewed_id IS NULL OR p_offset IS NULL OR p_offset<0 OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 THEN
  RAISE EXCEPTION 'Datos invalidos' USING ERRCODE='22023'; END IF;
 IF p_reviewed_id=ANY(vicino_guard.bloqueados_conmigo()) OR NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=p_reviewed_id AND NOT is_hidden) THEN
  RAISE EXCEPTION 'Vendedor no disponible' USING ERRCODE='PT404'; END IF;
 WITH eligible AS MATERIALIZED(SELECT * FROM public.reviews r WHERE r.reviewed_id=p_reviewed_id
  AND r.review_type='buyer_to_seller' AND r.visible AND NOT r.is_hidden
  AND NOT r.reviewer_id=ANY(vicino_guard.bloqueados_conmigo())),
 page AS(SELECT * FROM eligible ORDER BY created_at DESC,id DESC OFFSET p_offset LIMIT p_limit)
 SELECT jsonb_build_object('reviews',coalesce((SELECT jsonb_agg(jsonb_build_object(
  'id',r.id,'rating',r.rating,'comentario',r.comentario,'created_at',r.created_at,'review_type',r.review_type,
  'respuesta',r.respuesta,'respuesta_fecha',r.respuesta_fecha,'reviewer_id',r.reviewer_id,
  'is_verified',vicino_guard.review_is_verified(r.id),
  'profiles',(SELECT jsonb_build_object('id',p.id,'nombre',p.nombre,'foto',p.foto,'trust_level',p.trust_level,
    'es_vendedor',p.es_vendedor,'seller_type',p.seller_type,'nombre_negocio',p.nombre_negocio) FROM public.profiles p WHERE p.id=r.reviewer_id),
  'products_services',(SELECT jsonb_build_object('id',p.id,'titulo',p.titulo,'slug',p.slug,'categoria',p.categoria,'imagen_principal',p.imagen_principal)
    FROM public.products_services p WHERE p.id=r.product_id AND NOT p.is_hidden AND p.estatus::text<>'eliminado')) ORDER BY r.created_at DESC,r.id DESC) FROM page r),'[]'::jsonb),
  'summary',(SELECT jsonb_build_object('count',count(*),'average',coalesce(avg(rating),0),'buckets',jsonb_build_object(
    '1',count(*) FILTER(WHERE rating=1),'2',count(*) FILTER(WHERE rating=2),'3',count(*) FILTER(WHERE rating=3),
    '4',count(*) FILTER(WHERE rating=4),'5',count(*) FILTER(WHERE rating=5))) FROM eligible),
  'own_local_review',vicino_guard.own_local_review(p_reviewed_id)) INTO result;
 RETURN result;
END; $$;

COMMIT;
