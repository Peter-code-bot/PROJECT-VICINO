-- El ranking de una categoría cuenta lo que hoy está en esa categoría.
--
-- Al cambiar de categoría, una publicación guarda la nueva en product_categories (la principal) y conserva en products_services la
-- que tenía al publicarse. El ranking leía esta última. Aquí las dos funciones que lo hacen leen la principal, la que se ve en la ficha:
--
--   recompute_seller_rankings_for_category   qué ventas cuentan. Corre cada madrugada: el mes en curso queda bien al día siguiente
--                                            del cambio, en la categoría nueva y en la de antes. Los días 1 y 2 también se recalcula el mes que acaba de
--                                            cerrar; los anteriores, y las filas congeladas, no se tocan.
--   get_ranking_hiperlocal                   desde qué publicación se mide la distancia.
--
-- Se cambia solo esa condición, a partir de la función instalada: lo demás, sus permisos y su firma quedan igual. Aplicarla no
-- recalcula nada ni toca ninguna fila.
--
-- ORDEN CON LA WEB: da igual.
-- ORDEN CON 20261231006300, que reescribe get_ranking_hiperlocal: esta va después. Al revés, aquella se detiene.
-- FRENO. Cada función tiene que ser una de las revisadas, o ya la de aquí. Con otro cuerpo hay una versión posterior y no se pisa.
-- Sin BEGIN/COMMIT: la transacción la pone quien la aplica. Se puede repetir.
-- Reversión: docs/rollback/20261231005700_el_ranking_sigue_a_la_categoria_principal_rollback.sql
-- Prueba: scripts/test-ranking-sigue-a-la-categoria-sql.ts

SET LOCAL lock_timeout = '5s';
DO $principal$
DECLARE
  -- La categoría principal de la publicación; si no tiene ninguna marcada, la que guardó al publicarse.
  v_principal CONSTANT text := 'coalesce((SELECT pc.categoria_id FROM product_categories pc WHERE pc.product_id = ps.id AND pc.is_primary), ps.categoria_id) = p_category_id';
  v     record;
  v_md5 text;
  v_def text;
  v_cual int;
BEGIN
  FOR v IN
    SELECT * FROM (VALUES
      ('public.recompute_seller_rankings_for_category(uuid,text)', 'ps.categoria_id = p_category_id', 2,
       ARRAY['339de57f0bc41190aa445e5a6e1e0a50'], ARRAY['cf2ff2d7b9521b612698ba17c7e170fa']),
      -- La de 20261206230000 y la de 20261231006300, que solo le agrega el desempate.
      ('public.get_ranking_hiperlocal(uuid,text,double precision,double precision,integer,integer)', 'ps.categoria_id  = p_category_id', 1,
       ARRAY['5654eeca34075795f27c7c3430750ffd', '6f86d9fe3547a2412ae3531fb81801a1'],
       ARRAY['512253eee947f97db89ba3d0e8b2775c', '56e1f1a67c85bd3d86be6d4e21fdbb9e'])
    ) AS t (firma, original, veces, viejas, nuevas)
  LOOP
    v_md5 := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure(v.firma));
    CONTINUE WHEN v_md5 = ANY (v.nuevas);
    v_cual := array_position(v.viejas, v_md5);
    IF v_cual IS NULL THEN
      RAISE EXCEPTION 'FRENO: % no es la esperada (md5 %). No se aplica nada.', v.firma, coalesce(v_md5, 'no existe');
    END IF;
    v_def := pg_get_functiondef(v.firma::regprocedure);
    IF (length(v_def) - length(replace(v_def, v.original, ''))) / length(v.original) <> v.veces THEN
      RAISE EXCEPTION 'FRENO: % no trae la condición que se cambia. No se aplica nada.', v.firma;
    END IF;
    EXECUTE replace(v_def, v.original, v_principal);
    v_md5 := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p WHERE p.oid = v.firma::regprocedure);
    IF v_md5 IS DISTINCT FROM v.nuevas[v_cual] THEN
      RAISE EXCEPTION '% no quedó como se esperaba (md5 %)', v.firma, v_md5;
    END IF;
  END LOOP;
END
$principal$;

DO $verifica$
BEGIN
  IF has_function_privilege('anon', 'public.recompute_seller_rankings_for_category(uuid,text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.recompute_seller_rankings_for_category(uuid,text)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.recompute_seller_rankings_for_category(uuid,text)', 'EXECUTE')
     OR NOT has_function_privilege('anon', 'public.get_ranking_hiperlocal(uuid,text,double precision,double precision,integer,integer)', 'EXECUTE') THEN
    RAISE EXCEPTION 'ranking: permisos inesperados';
  END IF;
END
$verifica$;
