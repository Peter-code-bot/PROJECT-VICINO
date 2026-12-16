-- Reversion de 20261208200000_mapa_exacta_solo_locales_revisados. Se corre a
-- mano en el SQL Editor del Dashboard; todo va en una sola transaccion.
--
-- Que quita: la barrera que solo deja activar la ubicacion exacta desde la
-- sesion administrativa y para un local revisado (zy_exacta_solo_local_revisado),
-- la revocacion automatica cuando un perfil deja de cumplir
-- (revocar_exactas_al_perder_local), sus dos funciones y su fila del ledger.
--
-- ANTES de correrla:
-- 1. Sin la barrera, una sesion de cliente vuelve a poder activar o mover un
--    punto exacto. Revertir solo esta migracion sirve para una incidencia de la
--    propia barrera, no para apagar la funcion. Para apagarla basta con revocar
--    las exactas; la barrera deja revocar sin restriccion:
--      UPDATE public.products_services SET ubicacion_precision = 'aproximada'
--       WHERE ubicacion_precision = 'exacta';
-- 2. Si se quieren restaurar despues, guardar antes la lista de exactas (en
--    Notion, no en el repo):
--      SELECT id FROM public.products_services WHERE ubicacion_precision = 'exacta';
-- 3. Para deshacer toda la ubicacion exacta, esta va primero, junto con
--    docs/rollback/20261207010000_mapa_v5_desde_el_servidor_rollback.sql, y al
--    final docs/rollback/20261108210000_ubicacion_exacta_por_publicacion_rollback.sql.
--    Con esta barrera viva, la de 20261108210000 haria fallar todo INSERT y
--    UPDATE de products_services, porque el trigger lee ubicacion_precision, y
--    tambien los cambios de perfil que disparan la revocacion; esa reversion lo
--    comprueba y aborta.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- Perfil antes que publicacion, el mismo orden que usa la revocacion.
DROP TRIGGER IF EXISTS revocar_exactas_al_perder_local ON public.profiles;
DROP FUNCTION IF EXISTS public.revocar_exactas_de_perfil_no_elegible();
DROP TRIGGER IF EXISTS zy_exacta_solo_local_revisado ON public.products_services;
DROP FUNCTION IF EXISTS public.restringir_exacta_a_local_revisado();

DELETE FROM supabase_migrations.schema_migrations
 WHERE version = '20261208200000' AND name = 'mapa_exacta_solo_locales_revisados';

-- Si algo quedo en pie, se aborta toda la transaccion y no cambia nada.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_trigger
              WHERE tgname IN ('zy_exacta_solo_local_revisado', 'revocar_exactas_al_perder_local'))
     OR to_regprocedure('public.restringir_exacta_a_local_revisado()') IS NOT NULL
     OR to_regprocedure('public.revocar_exactas_de_perfil_no_elegible()') IS NOT NULL
     OR EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations
                 WHERE version = '20261208200000') THEN
    RAISE EXCEPTION 'La reversion de 20261208200000 quedo incompleta; no se aplico nada';
  END IF;
END $$;

COMMIT;
