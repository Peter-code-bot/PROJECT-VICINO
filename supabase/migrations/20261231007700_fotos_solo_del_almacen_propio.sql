-- La foto de una publicacion o de una solicitud vive en el almacen de VICINO, en la carpeta de quien la publica.
--
-- La web ya lo comprueba antes de guardar (lib/media/validate-product-gallery.ts y app/actions/purchase-request.ts). Aqui lo
-- cuida tambien la base, para lo que se escriba sin pasar por la web. Mismo criterio que la foto de perfil (20261230006000).
--
-- Solo se miran las direcciones nuevas: las que la fila ya tenia se quedan, se pueden reacomodar y no estorban al editar lo demas.
-- Lo que escribe el servidor (sin sesion) sigue igual. No se mira que el archivo exista: eso y su contenido los comprueba la web.
--
-- ORDEN CON LA WEB: ninguno. La de hoy ya manda solo direcciones que cumplen.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261231007700_fotos_solo_del_almacen_propio_rollback.sql
-- Prueba: scripts/test-fotos-solo-del-almacen-propio-sql.ts

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION vicino_private.fotos_del_almacen_propio()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  -- Quien firma la sesion: la direccion de este proyecto. Sale del JWT que ya comprobo PostgREST.
  v_emisor text := auth.jwt()->>'iss';
  v_duena uuid;
  v_nuevas text[];
  v_antes text[] := '{}';
  v_prefijo text;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;

  IF TG_TABLE_NAME = 'products_services' THEN
    v_duena := NEW.creador_id;
    v_nuevas := pg_catalog.array_append(NEW.galeria_imagenes, NEW.imagen_principal);
    IF TG_OP = 'UPDATE' THEN
      v_antes := pg_catalog.array_append(OLD.galeria_imagenes, OLD.imagen_principal);
    END IF;
  ELSE
    v_duena := NEW.buyer_id;
    v_nuevas := ARRAY[NEW.image_url];
    IF TG_OP = 'UPDATE' THEN
      v_antes := ARRAY[OLD.image_url];
    END IF;
  END IF;

  IF v_emisor ~ '^(https://[^/:?#[:space:]@]+(:[0-9]+)?|http://(127[.]0[.]0[.]1|localhost)(:[0-9]+)?)/auth/v1$' THEN
    v_prefijo := pg_catalog."left"(v_emisor, -8) || '/storage/v1/object/public/product-media/' || v_duena::text || '/';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_catalog.unnest(v_nuevas) AS f(foto)
     WHERE f.foto <> ''
       AND NOT EXISTS (SELECT 1 FROM pg_catalog.unnest(v_antes) AS a(foto) WHERE a.foto = f.foto)
       AND (v_prefijo IS NULL
         OR NOT pg_catalog.starts_with(f.foto, v_prefijo)
         OR pg_catalog.substr(f.foto, pg_catalog.char_length(v_prefijo) + 1) !~ '^([A-Za-z0-9_-]+/)*[A-Za-z0-9_-]+[.][A-Za-z0-9]+$')
  ) THEN
    RAISE EXCEPTION 'No pudimos validar la foto. Elige una imagen e inténtalo de nuevo.'
      USING ERRCODE = '22023', DETAIL = 'foto';
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION vicino_private.fotos_del_almacen_propio() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER fotos_del_almacen_propio_trg
  BEFORE INSERT OR UPDATE OF imagen_principal, galeria_imagenes ON public.products_services
  FOR EACH ROW EXECUTE FUNCTION vicino_private.fotos_del_almacen_propio();

CREATE OR REPLACE TRIGGER fotos_del_almacen_propio_trg
  BEFORE INSERT OR UPDATE OF image_url ON public.purchase_requests
  FOR EACH ROW EXECUTE FUNCTION vicino_private.fotos_del_almacen_propio();
