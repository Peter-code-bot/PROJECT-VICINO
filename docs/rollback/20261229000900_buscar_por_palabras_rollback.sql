-- Reversión de 20261229000900_buscar_por_palabras.sql: buscar_publicaciones vuelve a la de 20261229000100, que pide la
-- frase tal cual. No hay que publicar nada antes ni después. No toca las publicaciones.

BEGIN;
SET LOCAL lock_timeout = '5s';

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

DROP FUNCTION IF EXISTS vicino_guard.buscar_coincide(text, text[], text[], text, text);
DROP FUNCTION IF EXISTS vicino_guard.buscar_raices(text);
DROP FUNCTION IF EXISTS vicino_guard.buscar_palabras(text);
DROP FUNCTION IF EXISTS vicino_guard.buscar_letras(text);
DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261229000900';

NOTIFY pgrst, 'reload schema';

COMMIT;
