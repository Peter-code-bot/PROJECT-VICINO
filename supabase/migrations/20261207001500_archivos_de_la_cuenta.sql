-- archivos_de_la_cuenta: todos los archivos de storage que subio una cuenta,
-- esten donde esten.
--
-- delete-account barre las carpetas de la convencion de cada bucket
-- ({usuario}/, {chat}/{usuario}/, {comunidad}/{usuario}/ ...), pero hay
-- archivos que no viven en ninguna carpeta con el id de la persona: las fotos
-- de producto que se subian a product-media/temp/ hasta abril de 2026 solo se
-- pueden atribuir por el dueno del objeto. Y una convencion nueva que nadie le
-- cuente a delete-account volveria a dejar archivos huerfanos sin que nada lo
-- dijera. Con esta funcion delete-account los busca por dueno, los borra y, al
-- final, comprueba que no quedo ninguno.
--
-- Diseno:
--   * owner_id (texto) es la columna actual de storage.objects; owner (uuid)
--     es la vieja y sigue llena en objetos antiguos. Se miran las dos.
--   * Pagina por cursor sobre bucket_id || '/' || name, con COLLATE "C" en el
--     WHERE y en el ORDER BY para que los dos ordenen igual. Un bucket no
--     lleva '/', asi que la clave no se repite. El cursor aguanta que entre
--     pagina y pagina se borren archivos; un offset se saltaria filas.
--   * 1000 por pagina, el max_rows de PostgREST. Si max_rows bajara, el cursor
--     sigue sirviendo: delete-account para en la primera pagina vacia.
--   * SECURITY INVOKER: la llama la service role, que ya lee storage.objects y
--     se salta la RLS. Si algun dia otro rol recibiera EXECUTE por error, solo
--     veria lo que su propia RLS ya le deja ver.
--   * Solo service_role la ejecuta. Supabase concede EXECUTE a anon y a
--     authenticated en cada funcion nueva de public (default privileges), y un
--     REVOKE ... FROM PUBLIC no les quita ese grant explicito: hay que
--     nombrarlos.
--   * search_path vacio y todo calificado.
--
-- Prueba: scripts/test-delete-account-sql.ts (PGlite).

CREATE OR REPLACE FUNCTION public.archivos_de_la_cuenta(
  p_usuario uuid,
  p_despues text DEFAULT ''
)
RETURNS TABLE (bucket text, ruta text)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT o.bucket_id, o.name
    FROM storage.objects AS o
   WHERE (o.owner_id = p_usuario::text OR o.owner = p_usuario)
     AND (o.bucket_id || '/' || o.name) COLLATE "C" > coalesce(p_despues, '') COLLATE "C"
   ORDER BY (o.bucket_id || '/' || o.name) COLLATE "C"
   LIMIT 1000
$$;

REVOKE ALL ON FUNCTION public.archivos_de_la_cuenta(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.archivos_de_la_cuenta(uuid, text) TO service_role;

COMMENT ON FUNCTION public.archivos_de_la_cuenta(uuid, text) IS
  'Objetos de storage cuyo dueno (owner_id u owner) es p_usuario, de 1000 en 1000 por cursor "bucket/ruta" (p_despues = la clave de la ultima fila; vacio para empezar). La usa delete-account para borrar lo que subio una cuenta fuera de las carpetas de la convencion y para comprobar que no quedo nada. Solo service_role; SECURITY INVOKER.';

NOTIFY pgrst, 'reload schema';

-- Comprobacion tras aplicar (como service_role, que es quien la llama):
--   BEGIN;
--   SET LOCAL ROLE service_role;
--   SELECT count(*) FROM public.archivos_de_la_cuenta('<uuid de una cuenta con archivos>', '');
--   ROLLBACK;
-- Y que ningun cliente la puede llamar:
--   SELECT has_function_privilege('anon', 'public.archivos_de_la_cuenta(uuid, text)', 'EXECUTE'),
--          has_function_privilege('authenticated', 'public.archivos_de_la_cuenta(uuid, text)', 'EXECUTE');
--   -- false, false
