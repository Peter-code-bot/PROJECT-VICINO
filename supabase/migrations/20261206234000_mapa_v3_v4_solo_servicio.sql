-- search_map_publications_v3 y _v4 dejan de poder llamarse desde un cliente:
-- solo service_role (y el dueno).
--
-- QUE CAMBIA. Las dos pierden EXECUTE para PUBLIC, anon y authenticated. v1 y
-- v2, las que usa la app, no cambian: siguen para authenticated.
--
-- POR QUE. v3 calcula sobre ubicacion_publica (~110 m) y v4 deja que quien
-- llama elija la rejilla. El nivel publico de hoy es la celda de ~1 km
-- (ubicacion_mapa), el de v1 y v2. Ninguna de las dos la llama la app:
-- /api/publications/map/coverage usa v2 salvo con VICINO_MAPA_RPC=v3, que no
-- esta puesta en produccion (Vercel, 6-dic-2026), y v4 solo la llama la rama
-- de #101, sin fusionar. En las 24 horas anteriores, la API no recibio ninguna
-- llamada a v1, v2, v3 ni v4.
--
-- CUANDO HAYA QUE VOLVER A ABRIRLAS.
--   * Encender VICINO_MAPA_RPC=v3 exige, en el mismo paso, devolver EXECUTE de
--     v3 a authenticated: la ruta solo cae a v2 con PGRST202 (funcion
--     ausente), no con 42501, y /mapa daria 503.
--   * #101 tiene que traer su propia migracion que devuelva EXECUTE de v4, y
--     antes hacer que v4 ignore la rejilla que pide el cliente.
--
-- Aplicada en produccion el 6-dic-2026 por el editor SQL, con la misma
-- transaccion que scripts/apply-migration.mjs.
-- Reversion: docs/rollback/20261206234000_mapa_v3_v4_solo_servicio_rollback.sql

REVOKE EXECUTE ON FUNCTION public.search_map_publications_v3(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.search_map_publications_v4(jsonb) FROM PUBLIC, anon, authenticated;

DO $verify$
BEGIN
  IF has_function_privilege('anon', 'public.search_map_publications_v3(jsonb)'::regprocedure, 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.search_map_publications_v3(jsonb)'::regprocedure, 'EXECUTE')
     OR has_function_privilege('anon', 'public.search_map_publications_v4(jsonb)'::regprocedure, 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.search_map_publications_v4(jsonb)'::regprocedure, 'EXECUTE') THEN
    RAISE EXCEPTION 'v3 o v4 siguen abiertas a un cliente';
  END IF;
  IF NOT has_function_privilege('service_role', 'public.search_map_publications_v3(jsonb)'::regprocedure, 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.search_map_publications_v4(jsonb)'::regprocedure, 'EXECUTE') THEN
    RAISE EXCEPTION 'service_role perdio EXECUTE de v3 o v4';
  END IF;
  -- Las que usa la app siguen abiertas a authenticated.
  IF NOT has_function_privilege('authenticated', 'public.search_map_publications_v1(jsonb)'::regprocedure, 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.search_map_publications_v2(jsonb)'::regprocedure, 'EXECUTE') THEN
    RAISE EXCEPTION 'v1 o v2 perdieron EXECUTE para authenticated';
  END IF;
END
$verify$;

NOTIFY pgrst, 'reload schema';
