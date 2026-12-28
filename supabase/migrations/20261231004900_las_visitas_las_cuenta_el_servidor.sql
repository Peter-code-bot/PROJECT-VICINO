-- Las visitas las cuenta el servidor.
--
-- increment_product_view queda solo para el servidor. La web cuenta con contar_visita (20261231004800), por
-- /api/publicaciones/visita. La funcion no cambia por dentro, y ninguna fila cambia al aplicarla.
--
-- ORDEN CON LA WEB: despues de publicar la web que llama a /api/publicaciones/visita. Una pestana abierta de antes recibe un 42501
-- al contar y no ensena nada: su visita no se cuenta, y la ficha sigue igual.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261231004900_las_visitas_las_cuenta_el_servidor_rollback.sql
-- Prueba: scripts/test-visitas-por-canal-sql.ts

SET LOCAL lock_timeout = '5s';

DO $freno$
BEGIN
  IF to_regprocedure('public.contar_visita(uuid,uuid,text)') IS NULL THEN
    RAISE EXCEPTION 'visitas: falta 20261231004800. No se aplica nada.';
  END IF;
END
$freno$;

REVOKE EXECUTE ON FUNCTION public.increment_product_view(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.increment_product_view(uuid) TO service_role;

DO $verify$
BEGIN
  IF has_function_privilege('anon', 'public.increment_product_view(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.increment_product_view(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'visitas: increment_product_view no quedo solo para el servidor. No se aplica nada.';
  END IF;
END
$verify$;
