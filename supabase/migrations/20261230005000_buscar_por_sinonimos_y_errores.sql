-- Buscar encuentra también por sinónimos/modismos mexicanos de categorías activas y con
-- tolerancia acotada a 1 error de tecleo (SEARCH-20261222).
--
-- Mantiene exactamente la misma firma, parámetros, retorno, filtros de privacidad/bloqueos/zona
-- y orden determinístico que 20261229000900_buscar_por_palabras.sql. Cero deriva de tipos y
-- sin depender del orden de despliegue respecto a la web.
--
-- Niveles de relevancia (coincide DESC):
--   4: frase exacta o todas las palabras literales/prefijo en título, tienda o descripción.
--   3: todas las palabras por raíz española o fonética en título, tienda o descripción.
--   2: nombre literal/raíz de categoría activa, o 1 error de tecleo acotado (largo >= 5) en
--      título, tienda o descripción.
--   1: sinónimo o modismo mexicano de categoría activa (alineado con @vicino/shared).
--   0: no coincide.
--
-- Se puede repetir (idempotente). Sin BEGIN/COMMIT: la transacción la pone quien la aplica.
-- Reversión: docs/rollback/20261230005000_buscar_por_sinonimos_y_errores_rollback.sql
-- Prueba: scripts/test-buscar-sinonimos-sql.ts

SET LOCAL lock_timeout = '5s';

-- FRENO. Cambia la función de 20261229000900, o ella misma. Con otro cuerpo hay una versión posterior y no se pisa.
DO $freno$
DECLARE
  v_md5 text := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
                  WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'buscar_publicaciones'
                  ORDER BY p.oid DESC LIMIT 1);
BEGIN
  IF v_md5 IS NULL OR v_md5 NOT IN ('6230324102528469f058b2e0b50b2ec5', '2b94cdb780250d93ba0e296bc03fbaae') THEN
    RAISE EXCEPTION 'FRENO: buscar_publicaciones no es la esperada (md5 %). No se aplica nada.', v_md5;
  END IF;
END
$freno$;

-- Sinónimos y modismos mexicanos equivalentes a cada categoría activa (para buscar publicaciones
-- sin devolver artículos no relacionados de categorías amplias como «comida» o «ropa»).
-- El mapeo específico artículo -> categoría vive completo en packages/shared/src/constants/categories.ts.
-- No incluye categorías ocultas en revisión (cuidado-personas).
CREATE OR REPLACE FUNCTION vicino_guard.buscar_sinonimos_categoria(p_slug text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = ''
AS $sinonimos$
  SELECT CASE p_slug
    WHEN 'comida' THEN 'comida alimentos antojitos fonda cocina'
    WHEN 'postres' THEN 'dulces postres reposteria pasteleria confiteria'
    WHEN 'abarrotes' THEN 'abarrotes despensa viveres tiendita verduleria fruteria'
    WHEN 'ropa' THEN 'ropa prendas vestimenta moda boutique'
    WHEN 'calzado' THEN 'calzado zapatos tenis'
    WHEN 'joyeria' THEN 'joyeria alhajas bisuteria'
    WHEN 'tecnologia' THEN 'tecnologia electronica gadgets cel compu'
    WHEN 'videojuegos-consolas' THEN 'videojuegos consolas gaming gamer'
    WHEN 'hogar' THEN 'hogar decoracion jardin'
    WHEN 'muebles' THEN 'muebles mobiliario'
    WHEN 'electrodomesticos' THEN 'electrodomesticos linea blanca'
    WHEN 'herramientas' THEN 'ferreteria herramientas tlapaleria'
    WHEN 'materiales-construccion-menudeo' THEN 'materiales construccion obra menudeo'
    WHEN 'productos-limpieza' THEN 'productos limpieza aseo jarcieria'
    WHEN 'belleza' THEN 'belleza cosmetica cosmeticos cuidado personal'
    WHEN 'salud' THEN 'salud bienestar naturista'
    WHEN 'deportes' THEN 'deportes deportivo fitness'
    WHEN 'bicicletas-movilidad' THEN 'bicicletas bici bicis movilidad e-bike scooters'
    WHEN 'mascotas' THEN 'mascotas'
    WHEN 'bebes' THEN 'bebes ninos infantil'
    WHEN 'vehiculos' THEN 'vehiculos autos carros coches motos'
    WHEN 'autopartes-accesorios' THEN 'autopartes refacciones refa refas'
    WHEN 'libros' THEN 'libros libreria lectura'
    WHEN 'papeleria' THEN 'papeleria utiles escolares oficina'
    WHEN 'juguetes' THEN 'juguetes jugueteria'
    WHEN 'arte' THEN 'arte artesanias manualidades'
    WHEN 'instrumentos-musicales' THEN 'instrumentos musicales musica'
    WHEN 'coleccionables' THEN 'coleccionables coleccion antiguedades'
    WHEN 'flores' THEN 'flor flores floreria floristeria florista ramos bouquets arreglos florales'
    WHEN 'regalos' THEN 'regalos detalles obsequios recuerdos'
    WHEN 'empaques-desechables' THEN 'empaques desechables envases'
    WHEN 'servicios-hogar' THEN 'servicios hogar mantenimiento nineras cuidado de ninos'
    WHEN 'servicios-limpieza' THEN 'servicios limpieza aseo'
    WHEN 'jardineria-paisajismo' THEN 'jardineria paisajismo jardineros'
    WHEN 'construccion-remodelacion' THEN 'construccion remodelacion albanileria obra'
    WHEN 'lavanderia-tintoreria' THEN 'lavanderia tintoreria planchado lavado en seco'
    WHEN 'costura-confeccion' THEN 'costura confeccion sastreria modista'
    WHEN 'servicios-belleza' THEN 'belleza barberia barber barbero barberos peluqueria estetica estilista'
    WHEN 'servicios-automotriz' THEN 'automotriz mecanico mecanica autolavado car wash taller'
    WHEN 'servicios-mascotas' THEN 'mascotas veterinaria veterinario estetica canina paseo de perros'
    WHEN 'profesionistas' THEN 'profesionistas contador abogado arquitecto consultor gestoria tramites'
    WHEN 'educacion' THEN 'educacion clases tutorias cursos profe profesor'
    WHEN 'deportes-aventura' THEN 'deportes aventura entrenador gym gimnasio'
    WHEN 'eventos' THEN 'eventos fiesta fiestas antro antros pedas vida nocturna rp conciertos festivales ferias bazares tocadas party'
    WHEN 'servicios-eventos' THEN 'servicios eventos banquetes dj salon de eventos'
    WHEN 'entretenimiento' THEN 'entretenimiento shows animacion'
    WHEN 'transporte' THEN 'transporte mudanzas fletes traslados gruas'
    WHEN 'paqueteria-mensajeria' THEN 'paqueteria mensajeria envios mandados mandaditos reparto'
    WHEN 'diseno-tech' THEN 'diseno tecnologia desarrollo web software'
    WHEN 'reparacion-tecnologia' THEN 'reparacion tecnologia celulares computadoras consolas soporte tecnico'
    WHEN 'marketing-publicidad' THEN 'marketing publicidad redes sociales campanas'
    WHEN 'impresion-rotulacion' THEN 'impresion imprenta rotulacion serigrafia'
    WHEN 'salud-terapias' THEN 'salud terapias psicologia nutricion fisioterapia dentista cuidado de adultos mayores'
    WHEN 'fotografia' THEN 'fotografia fotografo video'
    WHEN 'inmuebles' THEN 'inmuebles bienes raices departamentos depa depas cuartos casas locales oficinas renta'
    WHEN 'turismo-hospedaje' THEN 'turismo hospedaje hoteles cabanas airbnb tours viajes'
    WHEN 'empleos' THEN 'empleos trabajo vacantes chamba jale contratacion'
    WHEN 'proveedores-mayoreo' THEN 'proveedores mayoreo granel'
    WHEN 'otros' THEN 'otros productos'
    WHEN 'otros-servicios' THEN 'otros servicios'
    ELSE NULL
  END;
$sinonimos$;

-- Tolerancia acotada a 1 error de tecleo (Damerau-Levenshtein <= 1) sin extensiones externas.
-- Solo compara palabras >= 5 letras con diferencia de largo <= 1 y misma inicial (o transposición
-- de las 2 primeras letras), para evitar falsos positivos y proteger el rendimiento.
CREATE OR REPLACE FUNCTION vicino_guard.buscar_parece(p_buscada text, p_candidata text)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SET search_path = ''
AS $parece$
DECLARE
  v_a text := replace(p_buscada, 'ñ', 'n');
  v_b text := replace(p_candidata, 'ñ', 'n');
  v_la integer := length(v_a);
  v_lb integer := length(v_b);
  v_i integer := 1;
  v_corta text;
  v_larga text;
BEGIN
  IF v_a IS NULL OR v_b IS NULL OR v_la < 5 OR v_lb < 5 OR abs(v_la - v_lb) > 1 OR v_a = v_b THEN
    RETURN false;
  END IF;

  IF left(v_a, 1) <> left(v_b, 1)
     AND NOT (substr(v_a, 1, 1) = substr(v_b, 2, 1) AND substr(v_a, 2, 1) = substr(v_b, 1, 1)) THEN
    RETURN false;
  END IF;

  IF v_la = v_lb THEN
    WHILE v_i <= v_la AND substr(v_a, v_i, 1) = substr(v_b, v_i, 1) LOOP
      v_i := v_i + 1;
    END LOOP;
    IF v_i > v_la THEN
      RETURN false;
    END IF;
    IF v_i < v_la
       AND substr(v_a, v_i, 1) = substr(v_b, v_i + 1, 1)
       AND substr(v_a, v_i + 1, 1) = substr(v_b, v_i, 1) THEN
      RETURN substr(v_a, v_i + 2) = substr(v_b, v_i + 2);
    END IF;
    RETURN substr(v_a, v_i + 1) = substr(v_b, v_i + 1);
  END IF;

  IF v_la < v_lb THEN
    v_corta := v_a;
    v_larga := v_b;
  ELSE
    v_corta := v_b;
    v_larga := v_a;
  END IF;
  WHILE v_i <= length(v_corta) AND substr(v_corta, v_i, 1) = substr(v_larga, v_i, 1) LOOP
    v_i := v_i + 1;
  END LOOP;
  RETURN substr(v_corta, v_i) = substr(v_larga, v_i + 1);
END
$parece$;

-- Reemplaza la firma de 5 argumentos para evitar sobrecargas ambiguas.
DROP FUNCTION IF EXISTS vicino_guard.buscar_coincide(text, text[], text[], text, text);
DROP FUNCTION IF EXISTS vicino_guard.buscar_coincide(text, text[], text[], text, text, text);

-- 4: frase exacta o todas las palabras literales/prefijo en título/tienda/descripción.
-- 3: todas las palabras por raíz/fonética en título/tienda/descripción.
-- 2: nombre de categoría activa, o 1 error de tecleo acotado (largo >= 5) en título/tienda/descripción.
-- 1: sinónimo/modismo mexicano de categoría activa (o 1 error acotado >= 5 en esos sinónimos).
-- 0: no coincide.
CREATE OR REPLACE FUNCTION vicino_guard.buscar_coincide(
  p_frase text,
  p_palabras text[],
  p_raices text[],
  p_dice text,
  p_categorias text,
  p_cat_sinonimos text DEFAULT NULL,
  p_brutas text[] DEFAULT NULL
)
RETURNS integer
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SET search_path = ''
AS $coincide$
DECLARE
  v_dice       text := vicino_guard.buscar_letras(p_dice);
  v_raices     text[];
  v_tokens     text[];
  v_categoria  text;
  v_de_ella    text[];
  v_sin_txt    text;
  v_sin_raices text[];
  v_sin_tokens text[];
  v_palabra    text;
  v_bruta      text;
  v_tok        text;
  v_tok_sing   text;
  v_hallada    boolean;
  v_nivel      integer := 4;
BEGIN
  IF strpos(v_dice, p_frase) > 0 OR strpos(replace(v_dice, 'ñ', 'n'), p_frase) > 0 THEN
    RETURN 4;
  ELSIF cardinality(p_palabras) = 0 THEN
    RETURN 0;
  END IF;

  -- Palabra por palabra solo el principio: sacarle las raíces a un texto larguísimo es lo que más tarda.
  v_dice := vicino_guard.buscar_palabras(left(v_dice, 1500));
  v_raices := vicino_guard.buscar_raices(v_dice);
  v_dice := v_dice || ' ' || replace(v_dice, 'ñ', 'n') || ' ';

  FOR i IN 1 .. cardinality(p_palabras) LOOP
    v_palabra := p_palabras[i];
    v_bruta := coalesce(p_brutas[i], btrim(v_palabra));
    CONTINUE WHEN strpos(v_dice, ' ' || v_palabra) > 0;

    IF v_raices && string_to_array(p_raices[i], ' ') THEN
      v_nivel := least(v_nivel, 3);
      CONTINUE;
    END IF;

    -- Nivel 2a: nombre literal o raíz de categorías activas.
    IF v_categoria IS NULL THEN
      v_categoria := coalesce(vicino_guard.buscar_palabras(vicino_guard.buscar_letras(p_categorias)), '') || ' ';
      v_de_ella := vicino_guard.buscar_raices(v_categoria);
    END IF;
    IF strpos(v_categoria, ' ' || v_palabra) > 0 OR v_de_ella && string_to_array(p_raices[i], ' ') THEN
      v_nivel := least(v_nivel, 2);
      CONTINUE;
    END IF;

    -- Nivel 2b: tolerancia acotada a 1 error de tecleo en palabras >= 5 letras (contra los primeros 120 tokens).
    v_hallada := false;
    IF length(v_bruta) >= 5 OR length(btrim(v_palabra)) >= 5 THEN
      IF v_tokens IS NULL THEN
        v_tokens := ARRAY(
          SELECT DISTINCT t
            FROM regexp_split_to_table(btrim(v_dice), ' +') t
           WHERE length(t) >= 5
           LIMIT 120
        );
      END IF;
      FOREACH v_tok IN ARRAY v_tokens LOOP
        IF (length(v_bruta) >= 5 AND vicino_guard.buscar_parece(v_bruta, v_tok))
           OR (length(btrim(v_palabra)) >= 5 AND vicino_guard.buscar_parece(btrim(v_palabra), v_tok)) THEN
          v_hallada := true;
          EXIT;
        END IF;
        v_tok_sing := regexp_replace(
          regexp_replace(
            regexp_replace(v_tok, '([a-zñ]+[aeiou])ces$', '\1z'),
            '([aeiou][dlnrj])es$', '\1'
          ),
          '(...[aeiou])s$', '\1'
        );
        IF v_tok_sing <> v_tok AND length(v_tok_sing) >= 5
           AND ((length(v_bruta) >= 5 AND vicino_guard.buscar_parece(v_bruta, v_tok_sing))
                OR (length(btrim(v_palabra)) >= 5 AND vicino_guard.buscar_parece(btrim(v_palabra), v_tok_sing))) THEN
          v_hallada := true;
          EXIT;
        END IF;
      END LOOP;
    END IF;
    IF v_hallada THEN
      v_nivel := least(v_nivel, 2);
      CONTINUE;
    END IF;

    -- Nivel 1: sinónimos/modismos mexicanos de categorías activas (y 1 error acotado en largo >= 5).
    IF v_sin_txt IS NULL THEN
      v_sin_txt := coalesce(vicino_guard.buscar_palabras(vicino_guard.buscar_letras(coalesce(p_cat_sinonimos, ''))), '') || ' ';
      v_sin_raices := CASE WHEN btrim(v_sin_txt) = '' THEN '{}'::text[] ELSE vicino_guard.buscar_raices(v_sin_txt) END;
    END IF;
    IF strpos(v_sin_txt, ' ' || v_palabra) > 0 OR (v_sin_raices && string_to_array(p_raices[i], ' ')) THEN
      v_nivel := 1;
      CONTINUE;
    END IF;

    IF length(v_bruta) >= 5 AND btrim(v_sin_txt) <> '' THEN
      IF v_sin_tokens IS NULL THEN
        v_sin_tokens := ARRAY(
          SELECT DISTINCT t
            FROM regexp_split_to_table(btrim(v_sin_txt), ' +') t
           WHERE length(t) >= 5
           LIMIT 80
        );
      END IF;
      FOREACH v_tok IN ARRAY v_sin_tokens LOOP
        IF vicino_guard.buscar_parece(v_bruta, v_tok) THEN
          v_hallada := true;
          EXIT;
        END IF;
      END LOOP;
    END IF;
    IF NOT v_hallada THEN
      RETURN 0;
    END IF;
    v_nivel := 1;
  END LOOP;
  RETURN v_nivel;
END
$coincide$;

REVOKE ALL ON FUNCTION
  vicino_guard.buscar_letras(text),
  vicino_guard.buscar_palabras(text),
  vicino_guard.buscar_raices(text),
  vicino_guard.buscar_sinonimos_categoria(text),
  vicino_guard.buscar_parece(text, text),
  vicino_guard.buscar_coincide(text, text[], text[], text, text, text, text[])
FROM PUBLIC, anon, authenticated;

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
  v_brutas    text[] := v_palabras;
  v_raices    text[] := ARRAY(SELECT array_to_string(vicino_guard.buscar_raices(p), ' ') FROM unnest(v_palabras) p);
  v_bloqueos  uuid[] := vicino_guard.bloqueados_conmigo();
  v_orden     text   := coalesce(p_orden, 'newest');
  v_categoria uuid;
  v_centro    public.geography;
  v_radio     integer;
BEGIN
  -- En singular, para lo que empieza igual: celulares y celular, depas y departamento, lápices y lápiz, luces y luz.
  -- Las de tres letras, enteras: «par» no es «para».
  v_palabras := ARRAY(SELECT CASE WHEN length(uno.p) < 4 THEN uno.p || ' ' ELSE uno.p END FROM (
    SELECT regexp_replace(
             regexp_replace(
               regexp_replace(p, '([a-zñ]+[aeiou])ces$', '\1z'),
               '([aeiou][dlnrj])es$', '\1'
             ),
             '(...[aeiou])s$', '\1'
           ) AS p
      FROM unnest(v_palabras) p) uno);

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
        SELECT CASE WHEN v_texto IS NULL THEN 4 ELSE vicino_guard.buscar_coincide(
                 v_texto, v_palabras, v_raices,
                 -- El nombre que enseña la cuenta: el de la tienda, si tiene. La misma regla que publicProfileSearchFilter.
                 concat_ws(chr(10), ps.titulo,
                   CASE WHEN pr.es_vendedor AND pr.seller_type = 'business' THEN pr.nombre_negocio ELSE pr.nombre END, ps.descripcion),
                 cats.nombres,
                 cats.sinonimos,
                 v_brutas) END AS coincide
          FROM (
            SELECT string_agg(c.nombre, ' ') AS nombres,
                   string_agg(vicino_guard.buscar_sinonimos_categoria(c.slug), ' ') AS sinonimos
              FROM public.product_categories suyas
              JOIN public.categories c ON c.id = suyas.categoria_id AND c.activo
             WHERE suyas.product_id = ps.id
          ) cats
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
  v_fn CONSTANT regprocedure := 'public.buscar_publicaciones(text,text,text,numeric,numeric,uuid[],double precision,double precision,integer,text,integer,integer)'::regprocedure;
  v_orden text;
BEGIN
  IF NOT has_function_privilege('anon', v_fn, 'EXECUTE') OR NOT has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
    RAISE EXCEPTION 'buscar_publicaciones: perdió sus permisos';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p
     WHERE p.pronamespace = 'vicino_guard'::regnamespace
       AND p.proname LIKE 'buscar\_%'
       AND (has_function_privilege('anon', p.oid, 'EXECUTE')
            OR has_function_privilege('authenticated', p.oid, 'EXECUTE'))
  ) THEN
    RAISE EXCEPTION 'vicino_guard.buscar_*: quedó alguna función expuesta a anon/authenticated';
  END IF;
  IF NOT coalesce(vicino_guard.buscar_sinonimos_categoria('flores'), '') LIKE '%floreria%'
     OR NOT coalesce(vicino_guard.buscar_sinonimos_categoria('eventos'), '') LIKE '%pedas%'
     OR vicino_guard.buscar_sinonimos_categoria('cuidado-personas') IS NOT NULL THEN
    RAISE EXCEPTION 'buscar_sinonimos_categoria: vocabulario inesperado';
  END IF;
  IF NOT vicino_guard.buscar_parece('flroes', 'flores')
     OR NOT vicino_guard.buscar_parece('guitara', 'guitarra')
     OR vicino_guard.buscar_parece('zzzzz', 'flores')
     OR vicino_guard.buscar_parece('pan', 'pán') THEN
    RAISE EXCEPTION 'buscar_parece: tolerancia acotada inesperada';
  END IF;

  FOREACH v_orden IN ARRAY ARRAY['nearest', 'newest', 'price_asc', 'price_desc', 'most_sold'] LOOP
    PERFORM b.total FROM public.buscar_publicaciones(p_texto => 'floreria', p_orden => v_orden) b;
    PERFORM b.total FROM public.buscar_publicaciones(p_texto => 'pedas', p_tipo => 'servicio',
      p_lat => 19.0437, p_lng => -98.1987, p_orden => v_orden) b;
  END LOOP;
END
$verifica$;

NOTIFY pgrst, 'reload schema';
