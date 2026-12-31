-- La copia de la galería de una publicación (media_assets) se escribe de una vez.
--
--   copiar_galeria_de_publicacion(publicación)
--       Deja en media_assets exactamente las fotos y videos que la publicación tiene guardados en galeria_imagenes, en su
--       orden. Todo va en una sola llamada: si algo falla, la copia se queda como estaba.
--
-- No recibe la lista: la lee de la publicación, que ya está guardada. Dos guardados a la vez no se mezclan.
-- Corre con los permisos de quien llama, así que las políticas de media_assets siguen decidiendo, y solo sirve para una
-- publicación propia que no esté eliminada. De products_services lee y aparta la fila; no escribe en ella.
--
-- QUITA FILAS, solo dentro de la función: las de la copia de esa publicación, para escribirlas de nuevo. Aplicarla no quita nada.
--
-- ORDEN CON LA WEB: ninguno. La web la usa si existe; si no, escribe la copia como hasta ahora.
-- Se puede repetir. Sin BEGIN/COMMIT: la transacción la pone quien la aplica.
-- Reversión: docs/rollback/20261231005300_copia_de_la_galeria_de_una_vez_rollback.sql
-- Prueba: scripts/test-copia-de-la-galeria-sql.ts

SET LOCAL lock_timeout = '5s';

-- FRENO. Si la función no está, o es esta misma, sigue. Con otro cuerpo hay una versión posterior y no se pisa.
DO $freno$
DECLARE
  v_md5 text := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
                  WHERE p.oid = to_regprocedure('public.copiar_galeria_de_publicacion(uuid)'));
BEGIN
  IF v_md5 <> '4dc7e84e9c74fd863f8613bcc75f616f' THEN
    RAISE EXCEPTION 'FRENO: copiar_galeria_de_publicacion ya existe con otro cuerpo (md5 %). No se aplica nada.', v_md5;
  END IF;
END
$freno$;

CREATE OR REPLACE FUNCTION public.copiar_galeria_de_publicacion(p_publicacion uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $copiar$
DECLARE
  v_fotos text[];
  v_tipo  text;
BEGIN
  -- Aparta la publicación: otro guardado de la misma espera su turno, y la copia sale de lo último que quedó.
  SELECT p.galeria_imagenes, CASE WHEN p.tipo::text = 'servicio' THEN 'servicio' ELSE 'producto' END
    INTO v_fotos, v_tipo
    FROM public.products_services p
   WHERE p.id = p_publicacion AND p.creador_id = (SELECT auth.uid()) AND p.estatus <> 'eliminado'
     FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Esa publicación no está disponible o no te pertenece.' USING ERRCODE = 'P0002';
  END IF;

  DELETE FROM public.media_assets m
   WHERE m.owner_id = p_publicacion AND m.owner_type IN ('producto', 'servicio');
  -- La misma regla de la web para saber si es video (VIDEO_EXT_RE, en lib/video-thumbnail.ts).
  INSERT INTO public.media_assets (owner_type, owner_id, type, url_original, order_index)
    SELECT v_tipo, p_publicacion,
           CASE WHEN f.foto ~* '\.(mp4|webm|mov)(\?[^#]*)?(#.*)?$' THEN 'video' ELSE 'image' END,
           f.foto, f.lugar - 1
      FROM unnest(v_fotos) WITH ORDINALITY AS f(foto, lugar)
     WHERE f.foto IS NOT NULL;
END
$copiar$;

COMMENT ON FUNCTION public.copiar_galeria_de_publicacion(uuid) IS
  'Deja en media_assets la galería que una publicación propia tiene guardada, en su orden y de una vez.';

REVOKE ALL ON FUNCTION public.copiar_galeria_de_publicacion(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.copiar_galeria_de_publicacion(uuid) TO authenticated;

DO $verifica$
DECLARE
  v_fn    CONSTANT regprocedure := 'public.copiar_galeria_de_publicacion(uuid)'::regprocedure;
  v_tabla CONSTANT regclass     := 'public.media_assets'::regclass;
BEGIN
  IF (SELECT p.prosecdef FROM pg_catalog.pg_proc p WHERE p.oid = v_fn)
     OR NOT has_function_privilege('authenticated', v_fn, 'EXECUTE')
     OR has_function_privilege('anon', v_fn, 'EXECUTE') THEN
    RAISE EXCEPTION 'copiar_galeria_de_publicacion: permisos inesperados';
  END IF;
  -- Con los permisos de quien llama: si las tablas no los dan, la función no serviría.
  IF NOT (SELECT c.relrowsecurity FROM pg_catalog.pg_class c WHERE c.oid = v_tabla)
     OR NOT has_table_privilege('authenticated', v_tabla, 'SELECT')
     OR NOT has_table_privilege('authenticated', v_tabla, 'INSERT')
     OR NOT has_table_privilege('authenticated', v_tabla, 'DELETE')
     OR NOT has_column_privilege('authenticated', 'public.products_services', 'galeria_imagenes', 'SELECT')
     OR NOT has_column_privilege('authenticated', 'public.products_services', 'tipo', 'SELECT') THEN
    RAISE EXCEPTION 'media_assets: sin RLS, o authenticated no puede escribir la copia';
  END IF;
END
$verifica$;

NOTIFY pgrst, 'reload schema';
