-- Reversión de 20261229000300_avisos_de_meta.sql.
--
-- Antes hay que quitar las dos direcciones del panel de Meta y publicar una web que no atienda los avisos: con ellas puestas
-- y sin esto, contestan 500. Quien ya tenga un código deja de ver cómo va su solicitud.
--
-- Las llaves y las cuentas siguen como están. Se pierde de quién es cada llave: si se vuelve a aplicar, un aviso de esa
-- persona ya no la encuentra hasta que su tienda se conecte otra vez.
--
-- Con una solicitud sin terminar se detiene sin quitar nada: se perdería a quién hay que borrarle lo suyo.
--
-- Va después de la de 20261229000400, y antes que las de 20261228001000 y 20261228000000.
-- Se corre a mano como postgres, entera: el BEGIN y el COMMIT la hacen una sola transacción. Se puede correr dos veces.

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $antes$
BEGIN
  -- La limpieza de la madrugada usa la tabla y la columna que se quitan aquí.
  IF to_regprocedure('redes_privadas.limpiar_mis_redes(integer)') IS NOT NULL THEN
    RAISE EXCEPTION 'Antes va la reversión de 20261229000400_borrar_en_las_redes.sql.';
  END IF;
  IF to_regclass('redes_privadas.solicitudes_de_borrado') IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM redes_privadas.solicitudes_de_borrado WHERE terminada_at IS NULL) THEN
      RAISE EXCEPTION 'Hay solicitudes de borrado sin terminar: primero se terminan.';
    END IF;
  END IF;
END
$antes$;

DROP FUNCTION IF EXISTS public.anotar_usuario_de_llave(uuid, text);
DROP FUNCTION IF EXISTS public.quitar_permiso_de_meta(text, timestamptz);
DROP FUNCTION IF EXISTS public.pedir_borrado_de_meta(text, timestamptz);
DROP FUNCTION IF EXISTS public.ver_solicitud_de_borrado(text);
DROP FUNCTION IF EXISTS redes_privadas.retirar_lo_de(text, timestamptz, text);
DROP TABLE IF EXISTS redes_privadas.solicitudes_de_borrado;
DROP FUNCTION IF EXISTS redes_privadas.olvidar_de_quien_era();
ALTER TABLE IF EXISTS redes_privadas.llaves DROP COLUMN IF EXISTS usuario_meta_id;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261229000300';

NOTIFY pgrst, 'reload schema';

COMMIT;
