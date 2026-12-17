-- Reversion de 20261108210000_ubicacion_exacta_por_publicacion.sql
-- Una sola transaccion (BEGIN..COMMIT): si algo falla a la mitad, no queda a medias.
--
-- ANTES de correr esto, revertir el codigo (merge revertido y redeploy): la
-- app nueva escribe ubicacion_precision al publicar y llama a
-- search_map_publications_v4, ubicacion_publica_de_publicacion y
-- ubicacion_de_mi_publicacion. Sin la app nueva, nada de esto se usa.
--
-- Para APAGAR la funcion sin tocar la base basta con el codigo: con la
-- migracion aplicada y la app anterior desplegada, todo se ve como antes.
--
-- Esto BORRA la eleccion exacta/aproximada de cada publicacion. Si se quiere
-- conservar, guardar antes:
--   SELECT id, ubicacion_precision, ubicacion_revision FROM public.products_services
--    WHERE ubicacion_precision = 'exacta';
--
-- ORDEN: esta reversion va al final. Antes se corren
--   docs/rollback/20261208200000_mapa_exacta_solo_locales_revisados_rollback.sql
--   docs/rollback/20261207010000_mapa_v5_desde_el_servidor_rollback.sql
-- La barrera de 20261208200000 lee ubicacion_precision en cada INSERT y UPDATE
-- de products_services: si sigue viva al borrar la columna, fallan todos los
-- INSERT y UPDATE de la tabla y los cambios de perfil que disparan la
-- revocacion. v5 tambien lee estas columnas. El bloque DO de abajo lo comprueba
-- y aborta sin cambiar nada.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_trigger
              WHERE tgname IN ('zy_exacta_solo_local_revisado', 'revocar_exactas_al_perder_local'))
     OR to_regprocedure('public.search_map_publications_v5(jsonb, uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'Antes de esta, correr las reversiones de 20261208200000 y de 20261207010000';
  END IF;
END $$;

DROP FUNCTION IF EXISTS public.search_map_publications_v4(jsonb);
DROP FUNCTION IF EXISTS public.ubicacion_publica_de_publicacion(uuid, integer);
DROP FUNCTION IF EXISTS public.ubicacion_de_mi_publicacion(uuid);
DROP TRIGGER IF EXISTS zz_ubicacion_publica_derivada ON public.products_services;
DROP FUNCTION IF EXISTS public.derivar_ubicacion_publica();
DROP FUNCTION IF EXISTS public.ubicacion_publica_punto(text, public.geometry, public.geography, integer);

ALTER TABLE public.products_services DROP CONSTRAINT IF EXISTS products_services_ubicacion_exacta_coherente;
ALTER TABLE public.products_services DROP CONSTRAINT IF EXISTS products_services_ubicacion_precision_valida;
ALTER TABLE public.products_services
  DROP COLUMN IF EXISTS ubicacion_exacta,
  DROP COLUMN IF EXISTS ubicacion_revision,
  DROP COLUMN IF EXISTS ubicacion_precision;

NOTIFY pgrst, 'reload schema';
COMMIT;

-- La fila del ledger se quita aparte, a mano:
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261108210000';
-- Y despues: node scripts/gen-types.mjs
