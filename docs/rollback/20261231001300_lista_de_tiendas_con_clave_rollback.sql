-- Reversión de 20261231001300_lista_de_tiendas_con_clave.sql.
--
-- La lista de qué tiendas pueden conectar sus redes vuelve a cambiarse con la sesión de un administrador, sin pasar por el
-- servidor. Antes hay que publicar una web que llame a la función de antes y lea la lista de audit_log: con la de ahora, la lista
-- no carga, y agregar o quitar una tienda falla sin cambiar nada. Lo demás sigue igual.
--
-- No se pierde nada: la lista y lo que quedó en audit_log se quedan.
--
-- Va antes que la de 20261228000000.
-- Se corre a mano como postgres, entera: el BEGIN y el COMMIT la hacen una sola transacción. Se puede correr dos veces.

BEGIN;

SET LOCAL lock_timeout = '5s';

-- Si alguna cambió después, aquí se perdería ese cambio, o se le devolvería el permiso a otra cosa.
DO $antes$
DECLARE
  v     RECORD;
  v_md5 TEXT;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('public.habilitar_redes_de_vendedor(uuid,boolean)',      'ba3e26b1c7e83d5a5db4d3cf4dcf8e5c', false),
      -- Estas ya no están si esto se corre otra vez.
      ('public.habilitar_redes_de_vendedor(uuid,uuid,boolean)', '4a5dd8b5e3ab73d6bf46ef5ac91a55a0', true),
      ('public.tiendas_habilitadas_para_redes()',               '58df809878479e803788c50b34f41b81', true)
    ) t(funcion, cuerpo, puede_faltar)
  LOOP
    v_md5 := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure(v.funcion));
    IF v_md5 IS DISTINCT FROM v.cuerpo AND NOT (v_md5 IS NULL AND v.puede_faltar) THEN
      RAISE EXCEPTION 'El cuerpo vivo de % no es el que dejó la migración (md5 %). No se revierte nada.', v.funcion, coalesce(v_md5, 'no está');
    END IF;
  END LOOP;
END
$antes$;

DROP FUNCTION IF EXISTS public.tiendas_habilitadas_para_redes();
DROP FUNCTION IF EXISTS public.habilitar_redes_de_vendedor(uuid, uuid, boolean);

GRANT EXECUTE ON FUNCTION public.habilitar_redes_de_vendedor(uuid, boolean) TO authenticated;
COMMENT ON FUNCTION public.habilitar_redes_de_vendedor(uuid, boolean) IS NULL;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231001300';

NOTIFY pgrst, 'reload schema';

COMMIT;
