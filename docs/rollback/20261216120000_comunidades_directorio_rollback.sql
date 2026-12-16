-- ===========================================================================
-- Reversion de 20261216120000_comunidades_directorio.sql
--
-- Deja la base como estaba antes de la migracion:
--   1. Se borran las cinco funciones nuevas (las RPC y la puerta de lectura).
--   2. Se quita el trigger directorio_se_apaga_al_salir y su funcion.
--   3. Se quita la columna community_members.en_directorio.
--
-- BORRA DATOS: quien habia aceptado aparecer en el directorio de cada
-- comunidad. Si hay que conservarlo, respaldar antes
--   SELECT community_id, user_id FROM public.community_members WHERE en_directorio;
-- No toca nada de 20261214120000 (fase 1).
--
-- Se aplica a mano y entera: el BEGIN y el COMMIT de abajo la hacen una sola
-- transaccion. Se puede correr dos veces: todo es IF EXISTS. lock_timeout
-- corta la espera si una sesion larga tiene tomada community_members; en ese
-- caso nada se aplica y se vuelve a correr.
-- ===========================================================================
BEGIN;

SET LOCAL lock_timeout = '5s';

-- 1. Las funciones (antes que la columna: la leen).
DROP FUNCTION IF EXISTS public.productos_de_comercios(uuid[], integer);
DROP FUNCTION IF EXISTS public.comercios_de_comunidad(uuid, text, uuid, integer);
DROP FUNCTION IF EXISTS public.estado_directorio_comunidad(uuid);
DROP FUNCTION IF EXISTS public.comunidad_exige_directorio(uuid);
DROP FUNCTION IF EXISTS public.aparecer_en_directorio_comunidad(uuid, boolean);

-- 2. El trigger y su funcion.
DROP TRIGGER IF EXISTS directorio_se_apaga_al_salir ON public.community_members;
DROP FUNCTION IF EXISTS public.comunidad_salida_apaga_directorio();

-- 3. La columna.
ALTER TABLE public.community_members DROP COLUMN IF EXISTS en_directorio;

DO $verify_rollback$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_attribute t
              WHERE t.attrelid = 'public.community_members'::regclass
                AND t.attname = 'en_directorio'
                AND NOT t.attisdropped) THEN
    RAISE EXCEPTION 'VERIFY ROLLBACK: community_members.en_directorio sigue ahi';
  END IF;
  IF to_regprocedure('public.comercios_de_comunidad(uuid, text, uuid, integer)') IS NOT NULL
     OR to_regprocedure('public.productos_de_comercios(uuid[], integer)') IS NOT NULL
     OR to_regprocedure('public.aparecer_en_directorio_comunidad(uuid, boolean)') IS NOT NULL THEN
    RAISE EXCEPTION 'VERIFY ROLLBACK: quedan funciones del directorio';
  END IF;
END
$verify_rollback$;

NOTIFY pgrst, 'reload schema';

COMMIT;
