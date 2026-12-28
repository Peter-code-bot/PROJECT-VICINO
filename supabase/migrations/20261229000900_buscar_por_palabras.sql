-- Buscar encuentra como escribe la gente.
--
-- buscar_publicaciones pedía la frase tal cual: «tazas» no encontraba «Taza de barro», ni «tacos pastor» los «Tacos al
-- pastor». Ahora, si la publicación no trae la frase, cada palabra se busca por su cuenta, en cualquier orden, y tienen
-- que estar todas en el título, la descripción o el nombre que enseña la cuenta:
--
--   como empieza   «compu» encuentra computadora; «depas», departamento; «celulares», celular (las de tres letras, enteras)
--   por su raíz    «tazas», taza; «reparar», reparación; «plomero», plomería
--   como suena     «tasa», taza; «beladoras», veladora; «hamburgesa», hamburguesa
--
-- «De», «para», «busco» o «barato» no cuentan: no dicen qué se busca. «Sin» sí: el pan sin gluten no es el que lo lleva.
-- También vale el nombre de sus categorías, así que «ropa de mujer» encuentra un vestido para mujer. Primero van las que lo
-- dicen, luego las de la misma raíz y al final las que completa su categoría.
--
-- Lo que ya salía sigue saliendo, salvo una cosa: la ñ ya cuenta, y «uña» no trae todo lo que dice «una».
--
-- Cada publicación se lee en cada búsqueda, como hasta ahora: con miles en una misma zona convendrá guardar sus raíces en
-- una columna.
--
-- ORDEN CON LA WEB: da igual. La función recibe y contesta lo mismo.
-- No cambia tablas. Se puede repetir. Sin BEGIN/COMMIT: la transacción la pone quien la aplica.
-- Reversión: docs/rollback/20261229000900_buscar_por_palabras_rollback.sql
-- Prueba: scripts/test-buscar-por-paginas-sql.ts

SET LOCAL lock_timeout = '5s';

-- FRENO. Cambia la función de 20261229000100, o ella misma. Con otro cuerpo hay una versión posterior y no se pisa.
DO $freno$
DECLARE
  v_md5 text := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
                  WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'buscar_publicaciones'
                  ORDER BY p.oid DESC LIMIT 1);
BEGIN
  IF v_md5 IS NULL OR v_md5 NOT IN ('4522ee63a71fc4c33e2f760341837f3d', '6230324102528469f058b2e0b50b2ec5') THEN
    RAISE EXCEPTION 'FRENO: buscar_publicaciones no es la esperada (md5 %). No se aplica nada.', v_md5;
  END IF;
END
$freno$;

-- En minúsculas y sin acentos. La ñ se queda: «uñas» no es «unas».
CREATE OR REPLACE FUNCTION vicino_guard.buscar_letras(p_texto text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = ''
AS $letras$
  SELECT translate(lower(p_texto), 'áàâäãåāéèêëēíìîïīóòôöõōúùûüūç', 'aaaaaaaeeeeeiiiiioooooouuuuuc');
$letras$;

-- Sus palabras, cada una con un espacio antes, y los números aparte: «iPhone13» es « iphone 13».
CREATE OR REPLACE FUNCTION vicino_guard.buscar_palabras(p_letras text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = ''
AS $palabras$
  SELECT regexp_replace(' ' || regexp_replace(p_letras, '([a-zñ])(?=[0-9])|([0-9])(?=[a-zñ])', '\1\2 ', 'g'), '[^a-z0-9ñ]+', ' ', 'g');
$palabras$;

-- La raíz de cada palabra, de dos formas. Como se escribe: con su acento en -ción, sin el que el diccionario no junta
-- reparación con reparar, y el oficio con quien lo hace (plomería, plomero). Y como suena: z es s, v es b, ll es y, no hay
-- h, y antes de e o i la c es s y la g y la gu son j.
CREATE OR REPLACE FUNCTION vicino_guard.buscar_raices(p_palabras text)
RETURNS text[]
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = ''
AS $raices$
  SELECT tsvector_to_array(to_tsvector('pg_catalog.spanish',
    regexp_replace(regexp_replace(replace(p_palabras, 'ñ', 'n'), 'cion\M', 'ción', 'g'), '(er|graf|log)ia(s?)\M', '\1a\2', 'g')
    || ' ' ||
    regexp_replace(regexp_replace(regexp_replace(replace(translate(replace(p_palabras, 'ñ', 'ni'), 'zv', 'sb'),
      'll', 'y'), 'gu?([ei])', 'j\1', 'g'), 'c([ei])', 's\1', 'g'), '(^|[^c])h', '\1', 'g')));
$raices$;

-- 3: la publicación dice lo que se busca. 2: dice algo de la misma raíz o que suena igual. 1: lo completa el nombre de sus
-- categorías. 0: no lo dice.
CREATE OR REPLACE FUNCTION vicino_guard.buscar_coincide(
  p_frase text, p_palabras text[], p_raices text[], p_dice text, p_categorias text
)
RETURNS integer
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SET search_path = ''
AS $coincide$
DECLARE
  v_dice      text    := vicino_guard.buscar_letras(p_dice);
  v_raices    text[];
  v_categoria text;
  v_de_ella   text[];
  v_nivel     integer := 3;
BEGIN
  IF strpos(v_dice, p_frase) > 0 OR strpos(replace(v_dice, 'ñ', 'n'), p_frase) > 0 THEN
    RETURN 3;
  ELSIF cardinality(p_palabras) = 0 THEN
    RETURN 0;
  END IF;

  -- Palabra por palabra solo el principio: sacarle las raíces a un texto larguísimo es lo que más tarda.
  v_dice := vicino_guard.buscar_palabras(left(v_dice, 1500));
  v_raices := vicino_guard.buscar_raices(v_dice);
  v_dice := v_dice || ' ' || replace(v_dice, 'ñ', 'n') || ' ';
  FOR i IN 1 .. cardinality(p_palabras) LOOP
    CONTINUE WHEN strpos(v_dice, ' ' || p_palabras[i]) > 0;
    IF v_raices && string_to_array(p_raices[i], ' ') THEN
      v_nivel := least(v_nivel, 2);
      CONTINUE;
    END IF;

    IF v_categoria IS NULL THEN
      v_categoria := coalesce(vicino_guard.buscar_palabras(vicino_guard.buscar_letras(p_categorias)), '') || ' ';
      v_de_ella := vicino_guard.buscar_raices(v_categoria);
    END IF;
    IF strpos(v_categoria, ' ' || p_palabras[i]) = 0 AND NOT v_de_ella && string_to_array(p_raices[i], ' ') THEN
      RETURN 0;
    END IF;
    v_nivel := 1;
  END LOOP;
  RETURN v_nivel;
END
$coincide$;

REVOKE ALL ON FUNCTION vicino_guard.buscar_letras(text), vicino_guard.buscar_palabras(text), vicino_guard.buscar_raices(text),
  vicino_guard.buscar_coincide(text, text[], text[], text, text) FROM PUBLIC;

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
  -- Lo que se escribe al buscar y no dice qué se busca.
  c_sobra     CONSTANT text[] := '{busco,quiero,necesito,compro,comprar,vendo,vende,venden,venta,ventas,servicio,servicios,cerca,barato,barata,baratos,baratas,puebla}';
  v_texto     text   := nullif(vicino_guard.buscar_letras(btrim(left(p_texto, 200))), '');
  v_palabras  text[] := ARRAY(SELECT p FROM regexp_split_to_table(vicino_guard.buscar_palabras(v_texto), ' ') p
                               WHERE (to_tsvector('pg_catalog.spanish', p) <> ''::tsvector OR p = 'sin') AND p <> ALL (c_sobra) LIMIT 10);
  v_raices    text[] := ARRAY(SELECT array_to_string(vicino_guard.buscar_raices(p), ' ') FROM unnest(v_palabras) p);
  v_bloqueos  uuid[] := vicino_guard.bloqueados_conmigo();
  v_orden     text   := coalesce(p_orden, 'newest');
  v_categoria uuid;
  v_centro    public.geography;
  v_radio     integer;
BEGIN
  -- En singular, para lo que empieza igual: celulares y celular, depas y departamento. Las de tres letras, enteras: «par»
  -- no es «para».
  v_palabras := ARRAY(SELECT CASE WHEN length(uno.p) < 4 THEN uno.p || ' ' ELSE uno.p END FROM (
    SELECT regexp_replace(regexp_replace(p, '([aeiou][dlnrj])es$', '\1'), '(...[aeiou])s$', '\1') AS p FROM unnest(v_palabras) p) uno);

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
    SELECT ps.id, ps.created_at, texto.coincide,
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
      CROSS JOIN LATERAL (
        SELECT CASE WHEN v_texto IS NULL THEN 3 ELSE vicino_guard.buscar_coincide(v_texto, v_palabras, v_raices,
                 -- El nombre que enseña la cuenta: el de la tienda, si tiene. La misma regla que publicProfileSearchFilter.
                 concat_ws(chr(10), ps.titulo,
                   CASE WHEN pr.es_vendedor AND pr.seller_type = 'business' THEN pr.nombre_negocio ELSE pr.nombre END, ps.descripcion),
                 (SELECT string_agg(c.nombre, ' ') FROM public.product_categories suyas
                    JOIN public.categories c ON c.id = suyas.categoria_id AND c.activo WHERE suyas.product_id = ps.id)) END AS coincide
        OFFSET 0
      ) texto
     WHERE ps.estatus = 'disponible' AND ps.is_hidden = false AND pr.is_hidden = false
       AND ps.creador_id <> ALL (v_bloqueos)
       AND (v_centro IS NULL OR (ps.ubicacion_mapa IS NOT NULL
             AND public.ST_DWithin(ps.ubicacion_mapa::public.geography, v_centro, v_radio)))
       AND (v_categoria IS NULL OR pc.categoria_id IS NOT NULL)
       AND (p_tipo IS NULL OR ps.tipo::text = p_tipo)
       AND (p_precio_min IS NULL OR ps.precio >= p_precio_min)
       AND (p_precio_max IS NULL OR ps.precio <= p_precio_max)
       AND (p_solo_de IS NULL OR ps.creador_id = ANY (p_solo_de))
       AND texto.coincide > 0
  )
  SELECT (SELECT count(*)::integer FROM cumplen),
         -- Primero las que dicen lo que se busca. Sin precio o sin fecha van al final. La fecha y el id deshacen los
         -- empates siempre igual: entre dos páginas ninguna se repite ni se pierde.
         ARRAY(SELECT c.id FROM cumplen c
                ORDER BY c.coincide DESC, c.secundaria, c.lugar NULLS LAST, c.created_at DESC NULLS LAST, c.id DESC
                LIMIT least(greatest(coalesce(p_cuantas, 20), 1), 100) OFFSET greatest(coalesce(p_desde, 0), 0));
END
$buscar$;

DO $verifica$
DECLARE
  v_fn    CONSTANT regprocedure := 'public.buscar_publicaciones(text,text,text,numeric,numeric,uuid[],double precision,double precision,integer,text,integer,integer)'::regprocedure;
  v_orden text;
BEGIN
  IF NOT has_function_privilege('anon', v_fn, 'EXECUTE') OR NOT has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
    RAISE EXCEPTION 'buscar_publicaciones: perdió sus permisos';
  END IF;
  -- La Á, la Ñ y la ü, por número: si el archivo llegó con otra codificación, no se aplica.
  IF vicino_guard.buscar_letras(chr(193) || chr(209) || chr(252)) IS DISTINCT FROM 'a' || chr(241) || 'u' THEN
    RAISE EXCEPTION 'buscar_letras: las letras con acento llegaron cambiadas';
  END IF;
  IF NOT vicino_guard.buscar_raices(' tasas') && vicino_guard.buscar_raices(' taza')
     OR NOT vicino_guard.buscar_raices(' reparar') && vicino_guard.buscar_raices(' reparacion')
     OR vicino_guard.buscar_raices(' tacos') && vicino_guard.buscar_raices(' taza') THEN
    RAISE EXCEPTION 'buscar_raices: no junta lo que debe';
  END IF;

  -- Búsquedas de verdad en cada orden, con zona y sin ella. Si alguna falla, no se aplica nada.
  FOREACH v_orden IN ARRAY ARRAY['nearest', 'newest', 'price_asc', 'price_desc', 'most_sold'] LOOP
    PERFORM b.total FROM public.buscar_publicaciones(p_texto => 'tazas de barro', p_orden => v_orden) b;
    PERFORM b.total FROM public.buscar_publicaciones(p_texto => 'busco comida', p_tipo => 'producto', p_precio_min => 1,
      p_lat => 19.0437, p_lng => -98.1987, p_orden => v_orden) b;
  END LOOP;
END
$verifica$;

NOTIFY pgrst, 'reload schema';
