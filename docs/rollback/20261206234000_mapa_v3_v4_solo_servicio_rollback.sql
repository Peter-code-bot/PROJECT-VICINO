-- Reversion de 20261206234000_mapa_v3_v4_solo_servicio.sql. Se corre a mano,
-- en el SQL Editor, como postgres.
--
-- Devuelve EXECUTE de search_map_publications_v3 y _v4 a authenticated, como
-- estaba antes de la migracion: la ACL leida en produccion el 6-dic-2026 era
-- postgres, authenticated y service_role en las dos. PUBLIC y anon no lo
-- tenian, asi que no se les devuelve.
--
-- OJO: vuelve a abrir v3 y v4 a cualquier sesion de usuario. Ninguna ruta de la
-- app las necesita: el mapa llama a v5 desde el servidor (20261207010000) y,
-- si v5 no existe, a v2.
--
-- Borra tambien la fila del registro, para que la migracion se pueda volver a
-- aplicar con scripts/apply-migration.mjs.
--
-- Nota del 14-dic-2026: el encabezado de la migracion describe el 6-dic. #101
-- se fusiono llamando a v5, sin reabrir v4, y VICINO_MAPA_RPC solo elige la
-- rejilla de v5: ponerla no exige devolver EXECUTE de v3 a authenticated.
BEGIN;

GRANT EXECUTE ON FUNCTION public.search_map_publications_v3(jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.search_map_publications_v4(jsonb) TO authenticated;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261206234000';

NOTIFY pgrst, 'reload schema';

COMMIT;
