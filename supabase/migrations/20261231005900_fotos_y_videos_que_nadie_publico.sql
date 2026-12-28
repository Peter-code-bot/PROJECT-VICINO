-- Fotos y videos que se subieron y no quedaron en ninguna publicación: cuántos son y cuáles.
--
-- ESTA MIGRACIÓN NO QUITA NINGÚN ARCHIVO NI NINGUNA FILA. Deja dos funciones que solo leen, para correrlas a mano.
--
--   limpieza_privada.medios_sin_publicar(margen)   un renglón por archivo de product-media que se subió hace más del margen (dos
--                                                  días como mínimo) y que nada en la base nombra. retenido_por vacío = candidato.
--   limpieza_privada.cuenta_de_medios_sin_publicar()   lo mismo, en números.
--
-- CUÁNDO SE CONSERVA. Si cualquier tabla nombra el archivo, en cualquier columna: otra publicación, también eliminada; una solicitud,
-- un perfil, una comunidad, un mensaje, una venta, una publicación programada para redes. No hay una lista de tablas que se pueda
-- quedar corta: se leen todas, también las que se agreguen después. Un video y su portada van juntos: si algo nombra a uno, se
-- quedan los dos.
--
-- retenido_por = {ruta_ajena}: no está directo en la carpeta de una cuenta que exista (temp/ antiguo, processed/ del proceso de
-- video, solicitudes-*). Se enseña y no es candidato: puede estar en uso.
--
-- Leen toda la base: a mano y de vez en cuando, no en una tarea. Quitar los archivos va aparte, por la API de Storage, y solo con la
-- lista vista y el sí por escrito del dueño.
--
-- Permisos: esquema privado, sin acceso para la app. Con un rol que no lea todas las filas o alguna tabla, se niegan: la lista
-- saldría de más.
--
-- ORDEN CON LA WEB: ninguno, la app no usa nada de esto.
-- Sin BEGIN/COMMIT: la transacción la pone quien la aplica. Se puede repetir.
-- Reversión: docs/rollback/20261231005900_fotos_y_videos_que_nadie_publico_rollback.sql
-- Prueba: scripts/test-fotos-que-nadie-publico-sql.ts
--
-- La cuenta:  SELECT limpieza_privada.cuenta_de_medios_sin_publicar();
-- La lista:   SELECT * FROM limpieza_privada.medios_sin_publicar() WHERE retenido_por = '{}';

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v record;
  v_md5 text;
BEGIN
  IF to_regnamespace('limpieza_privada') IS NULL THEN
    RAISE EXCEPTION 'medios: falta 20261224000000. No se aplica nada.';
  END IF;
  FOR v IN
    SELECT * FROM (VALUES
      ('limpieza_privada.medios_sin_publicar(interval)', '08b68f489e8171d9af6ce5d2050b8d90'),
      ('limpieza_privada.cuenta_de_medios_sin_publicar()', '6b47a5926bd13b961e2060821a2c6798')
    ) AS t (firma, nueva)
  LOOP
    v_md5 := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure(v.firma));
    IF v_md5 <> v.nueva THEN
      RAISE EXCEPTION 'FRENO: % ya existe con otro cuerpo (md5 %). No se aplica nada.', v.firma, v_md5;
    END IF;
  END LOOP;
END
$freno$;

CREATE OR REPLACE FUNCTION limpieza_privada.medios_sin_publicar(p_margen interval DEFAULT interval '2 days')
RETURNS TABLE (ruta text, bytes bigint, cuenta_id uuid, subido_en timestamptz, retenido_por text[])
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $fn$
DECLARE
  v_tabla     record;
  v_en_una    text[];
  v_nombrados text[] := '{}';
BEGIN
  IF p_margen IS NULL OR p_margen < interval '2 days' THEN
    RAISE EXCEPTION 'el margen es de dos días como mínimo' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles r
                  WHERE r.rolname = current_user AND (r.rolsuper OR r.rolbypassrls)) THEN
    RAISE EXCEPTION 'esta lista solo vale con un rol que lee todas las filas' USING ERRCODE = '42501';
  END IF;

  -- Cada archivo que nombra cada tabla, venga en un enlace, en una lista o dentro de un JSON. Hasta el primer punto y sin «_thumb»:
  -- así un video y su portada son el mismo.
  FOR v_tabla IN
    SELECT c.oid, s.nspname AS esquema, c.relname AS nombre
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace s ON s.oid = c.relnamespace
     WHERE c.relkind IN ('r', 'm')
       AND (s.nspname NOT LIKE 'pg\_%'
            AND s.nspname NOT IN ('information_schema', 'storage', 'auth', 'cron', 'net', 'vault', 'realtime', '_realtime', 'extensions',
                                  'pgsodium', 'graphql', 'supabase_migrations', 'supabase_functions')
            OR s.nspname = 'auth' AND c.relname = 'users')
  LOOP
    IF NOT has_table_privilege(v_tabla.oid, 'SELECT') THEN
      RAISE EXCEPTION 'no se puede leer %.%: la lista saldría de más', v_tabla.esquema, v_tabla.nombre USING ERRCODE = '42501';
    END IF;
    EXECUTE format(
      $lee$ SELECT array_agg(DISTINCT regexp_replace(m.partes[1], '_thumb$', ''))
              FROM %I.%I AS t
             CROSS JOIN LATERAL regexp_matches(regexp_replace(replace(t::text, '\', ''), '%%2F', '/', 'gi'),
                                               '([0-9a-fA-F-]{36}(?:/[A-Za-z0-9_-]+)+)', 'g') AS m(partes) $lee$,
      v_tabla.esquema, v_tabla.nombre) INTO v_en_una;
    v_nombrados := v_nombrados || coalesce(v_en_una, '{}');
  END LOOP;

  RETURN QUERY
  SELECT o.name,
         CASE WHEN (o.metadata->>'size') ~ '^[0-9]{1,18}$' THEN (o.metadata->>'size')::bigint END,
         f.id,
         o.created_at,
         CASE WHEN f.id IS NOT NULL
                   AND split_part(o.name, '/', 2) ~ '^[A-Za-z0-9_.-]+$'
                   AND split_part(o.name, '/', 2) !~ '^solicitudes-'
                   AND split_part(o.name, '/', 3) = ''
              THEN '{}'::text[] ELSE ARRAY['ruta_ajena'] END
    FROM storage.objects o
    LEFT JOIN public.profiles f ON f.id::text = split_part(o.name, '/', 1)
   WHERE o.bucket_id = 'product-media'
     AND greatest(o.created_at, o.updated_at) < now() - p_margen
     AND NOT EXISTS (SELECT 1 FROM unnest(v_nombrados) AS n(archivo) WHERE n.archivo = regexp_replace(split_part(o.name, '.', 1), '_thumb$', ''))
   ORDER BY o.name;
END
$fn$;

CREATE OR REPLACE FUNCTION limpieza_privada.cuenta_de_medios_sin_publicar()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $fn$
  SELECT jsonb_build_object(
           'archivos', count(*) FILTER (WHERE l.retenido_por = '{}'),
           'bytes', coalesce(sum(l.bytes) FILTER (WHERE l.retenido_por = '{}'), 0),
           'cuentas', count(DISTINCT l.cuenta_id) FILTER (WHERE l.retenido_por = '{}'),
           'el_mas_antiguo', min(l.subido_en) FILTER (WHERE l.retenido_por = '{}'),
           'se_conservan_por_su_ruta', count(*) FILTER (WHERE l.retenido_por <> '{}'))
    FROM limpieza_privada.medios_sin_publicar() l;
$fn$;

COMMENT ON FUNCTION limpieza_privada.medios_sin_publicar(interval) IS
  'Archivos de product-media subidos hace más del margen (dos días o más) que ninguna tabla nombra. retenido_por vacío = candidato. Solo lee.';
COMMENT ON FUNCTION limpieza_privada.cuenta_de_medios_sin_publicar() IS
  'Cuántos archivos de product-media no nombra nadie, cuánto pesan y de cuántas cuentas son. Solo lee.';

REVOKE ALL ON FUNCTION limpieza_privada.medios_sin_publicar(interval), limpieza_privada.cuenta_de_medios_sin_publicar()
  FROM PUBLIC, anon, authenticated, service_role;

DO $verifica$
DECLARE
  v_rol text;
BEGIN
  IF (SELECT count(*) FROM pg_catalog.pg_proc p
       WHERE p.oid IN (to_regprocedure('limpieza_privada.medios_sin_publicar(interval)'), to_regprocedure('limpieza_privada.cuenta_de_medios_sin_publicar()'))
         AND NOT p.prosecdef AND p.provolatile = 's' AND p.proconfig = ARRAY['search_path=""']) <> 2 THEN
    RAISE EXCEPTION 'medios: las funciones no quedaron como se esperaba';
  END IF;
  FOREACH v_rol IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF has_schema_privilege(v_rol, 'limpieza_privada', 'USAGE')
       OR has_function_privilege(v_rol, 'limpieza_privada.medios_sin_publicar(interval)', 'EXECUTE')
       OR has_function_privilege(v_rol, 'limpieza_privada.cuenta_de_medios_sin_publicar()', 'EXECUTE') THEN
      RAISE EXCEPTION 'medios: % alcanza las funciones', v_rol;
    END IF;
  END LOOP;
END
$verifica$;
