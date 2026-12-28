-- Quién sigue a quién lo leen sus dos lados: quien sigue ve a quién sigue, y la tienda ve quién la sigue.
--
-- Los dos números que enseña la página de una tienda a quien la visita salen de contar_seguidores (20261229000500).
-- Seguir y dejar de seguir quedan igual: cada quien, lo suyo.
--
-- ORDEN CON LA WEB: después de la web que usa contar_seguidores. Con la anterior, la página de una tienda ajena diría 0.
-- Se puede repetir. Sin BEGIN/COMMIT: la transacción la pone quien la aplica.
-- Reversión: docs/rollback/20261229000600_seguidores_de_sus_dos_lados_rollback.sql
-- Prueba: scripts/test-seguidores-de-sus-dos-lados-sql.ts

SET LOCAL lock_timeout = '5s';

-- FRENO. Sin la función, la página de la tienda se quedaría sin sus números.
DO $freno$
BEGIN
  IF to_regprocedure('public.contar_seguidores(uuid)') IS NULL THEN
    RAISE EXCEPTION 'FRENO: falta 20261229000500_contar_seguidores. No se aplica nada.';
  END IF;
END
$freno$;

DO $nombre$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_policy p
              WHERE p.polrelid = 'public.store_follows'::regclass AND p.polname = 'Anyone can view store follows') THEN
    ALTER POLICY "Anyone can view store follows" ON public.store_follows RENAME TO "Each side can view its store follows";
  END IF;
END
$nombre$;

ALTER POLICY "Each side can view its store follows" ON public.store_follows
  TO authenticated
  USING ((SELECT auth.uid()) IN (follower_id, store_id));

-- Sin cuenta no hay nada que leer ni que escribir aquí.
REVOKE ALL ON public.store_follows FROM anon;

DO $verifica$
BEGIN
  IF (SELECT count(*) FROM pg_catalog.pg_policies p
       WHERE p.schemaname = 'public' AND p.tablename = 'store_follows' AND p.cmd IN ('SELECT', 'ALL')) <> 1
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policies p
                     WHERE p.schemaname = 'public' AND p.tablename = 'store_follows' AND p.cmd = 'SELECT'
                       AND p.roles = ARRAY['authenticated'::name] AND p.qual LIKE '%follower_id%' AND p.qual LIKE '%store_id%')
     OR NOT (SELECT c.relrowsecurity FROM pg_catalog.pg_class c WHERE c.oid = 'public.store_follows'::regclass)
     OR has_table_privilege('anon', 'public.store_follows', 'SELECT, INSERT, UPDATE, DELETE')
     OR NOT has_table_privilege('authenticated', 'public.store_follows', 'SELECT') THEN
    RAISE EXCEPTION 'store_follows: permisos inesperados';
  END IF;
END
$verifica$;
