-- Cambia las columnas que devuelve: en produccion se quito antes a mano.
drop function if exists public.search_nearby_products_v4(double precision, double precision, integer, text, uuid[], timestamp with time zone, uuid, integer, boolean, boolean);
