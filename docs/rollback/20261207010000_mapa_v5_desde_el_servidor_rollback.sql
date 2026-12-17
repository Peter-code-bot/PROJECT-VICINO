-- Reversion de 20261207010000_mapa_v5_desde_el_servidor. Se corre a mano.
--
-- Borra search_map_publications_v5 y su registro. Se puede correr con la ruta del mapa ya
-- desplegada: sin v5 la ruta cae a v2 con el cliente del visitante (~1 km, sin
-- puntos exactos) y avisa una vez en Sentry. v4 no se toca.

begin;

DROP FUNCTION IF EXISTS public.search_map_publications_v5(jsonb, uuid);
DELETE FROM supabase_migrations.schema_migrations
WHERE version = '20261207010000' AND name = 'mapa_v5_desde_el_servidor';
NOTIFY pgrst, 'reload schema';

commit;
