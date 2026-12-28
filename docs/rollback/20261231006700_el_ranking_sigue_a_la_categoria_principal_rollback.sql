-- Revierte 20261231006700_el_ranking_sigue_a_la_categoria_principal.sql: el ranking vuelve a leer la categoría que la publicación
-- guardó al publicarse. No toca filas: el mes en curso se recalcula esa madrugada. Se puede repetir.
-- Va antes que el regreso de 20261231006300.

BEGIN;

SET LOCAL lock_timeout = '5s';
DO $original$
DECLARE
  -- La categoría principal de la publicación; si no tiene ninguna marcada, la que guardó al publicarse.
  v_principal CONSTANT text := 'coalesce((SELECT pc.categoria_id FROM product_categories pc WHERE pc.product_id = ps.id AND pc.is_primary), ps.categoria_id) = p_category_id';
  v     record;
  v_md5 text;
  v_def text;
BEGIN
  FOR v IN
    SELECT * FROM (VALUES
      ('public.recompute_seller_rankings_for_category(uuid,text)', 'ps.categoria_id = p_category_id', 2,
       '339de57f0bc41190aa445e5a6e1e0a50', 'cf2ff2d7b9521b612698ba17c7e170fa'),
      ('public.get_ranking_hiperlocal(uuid,text,double precision,double precision,integer,integer)', 'ps.categoria_id  = p_category_id', 1,
       '6f86d9fe3547a2412ae3531fb81801a1', '56e1f1a67c85bd3d86be6d4e21fdbb9e')
    ) AS t (firma, original, veces, vieja, nueva)
  LOOP
    v_md5 := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure(v.firma));
    CONTINUE WHEN v_md5 = v.vieja;
    IF v_md5 IS DISTINCT FROM v.nueva THEN
      RAISE EXCEPTION 'FRENO: % no es la que dejó la migración (md5 %). No se revierte nada.', v.firma, coalesce(v_md5, 'no existe');
    END IF;
    EXECUTE replace(pg_get_functiondef(v.firma::regprocedure), v_principal, v.original);
    v_md5 := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p WHERE p.oid = v.firma::regprocedure);
    IF v_md5 IS DISTINCT FROM v.vieja THEN
      RAISE EXCEPTION '% no regresó a como estaba (md5 %)', v.firma, v_md5;
    END IF;
  END LOOP;
END
$original$;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231006700';

COMMIT;
