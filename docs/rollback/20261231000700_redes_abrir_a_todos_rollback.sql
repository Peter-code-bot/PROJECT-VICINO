-- Reversión de 20261231000700_redes_abrir_a_todos.sql.
--
-- Vuelven a poder conectar solo las tiendas de la lista. Si estaba abierto a todas, las que ya conectaron siguen igual, y no se
-- desconecta a nadie. La web funciona igual: no hay orden.
--
-- Se pierde si estaba abierto o cerrado. Lo que quedó en audit_log se queda.
--
-- Va antes que la de 20261228000000.
-- Se corre a mano como postgres, entera: el BEGIN y el COMMIT la hacen una sola transacción. Se puede correr dos veces.

BEGIN;

SET LOCAL lock_timeout = '5s';

-- Sin ella, CREATE OR REPLACE la crearía de cero. Y si cambió después, se llevaría ese cambio.
DO $antes$
DECLARE
  v_md5 TEXT := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure('redes_privadas.en_el_piloto(uuid)'));
BEGIN
  IF v_md5 IS NULL OR v_md5 NOT IN ('1cc99cbdfa8ef054556a2c0e192ac3c7', 'e8d707684440d1ee5db108f10b0dd80d') THEN
    RAISE EXCEPTION 'El cuerpo vivo de redes_privadas.en_el_piloto no es el que dejó la migración (md5 %). No se revierte nada.', coalesce(v_md5, 'no está');
  END IF;
END
$antes$;

CREATE OR REPLACE FUNCTION redes_privadas.en_el_piloto(p_negocio_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM redes_privadas.habilitados h
      JOIN public.profiles p ON p.id = h.negocio_id
     WHERE h.negocio_id = p_negocio_id AND h.habilitado AND p.es_vendedor IS TRUE);
$$;

DROP FUNCTION IF EXISTS public.abrir_redes_a_todos(uuid, boolean);
DROP FUNCTION IF EXISTS public.redes_abiertas_a_todos();
DROP TABLE IF EXISTS redes_privadas.ajustes;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231000700';

NOTIFY pgrst, 'reload schema';

COMMIT;
