-- Reversion de 20261207010000_mapa_v5_desde_el_servidor. Se corre a mano.
--
-- Borra search_map_publications_v5. Se puede correr con la ruta del mapa ya
-- desplegada: sin v5 la ruta cae a v2 con el cliente del visitante (~1 km, sin
-- puntos exactos) y avisa una vez en Sentry. v4 no se toca.

begin;

DROP FUNCTION IF EXISTS public.search_map_publications_v5(jsonb, uuid);
NOTIFY pgrst, 'reload schema';

commit;
