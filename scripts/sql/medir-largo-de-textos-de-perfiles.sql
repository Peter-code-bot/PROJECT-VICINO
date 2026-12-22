-- =============================================================================
-- Medicion de SOLO LECTURA: largo de los textos de profiles
--
-- Para que sirve: comprobar, antes de aplicar 20261221182000 y despues, que
-- ninguna fila pasa de los topes de largo que esa migracion pone en profiles.
-- Son los que la app ya valida (packages/shared/src/validators/profile.ts) y
-- valen para lo que escribe un perfil: los RPC, el UPDATE directo de foto y
-- fcm_token, y el alta, que copia el nombre y la foto de la metadata de
-- auth.users.
--
-- Cada tope es un CHECK, y un CHECK se exige en cada INSERT y en cada UPDATE
-- de la fila, aunque el UPDATE toque otra columna: una sola fila vieja por
-- encima del tope haria fallar su last_seen_at, sus calificaciones y cualquier
-- edicion. Por eso el ultimo numero de las filas 10 a 21 ("filas de mas de N")
-- tiene que dar 0. Las filas 22 a 26 son contexto y no tienen por que dar 0.
-- La migracion tambien reescribe handle_new_user, y se niega si no es la version
-- que conoce o si ningun trigger del alta la llama. Antes de aplicarla:
--   fila 35: 20260714000001 / si / search_path public, pg_temp
--   fila 36: trae on_auth_user_created -> handle_new_user(), y si hay otros,
--            ninguno crea el perfil (metricas_baja_cuenta es de la baja)
--   fila 40: ninguno de los CHECK que pone la migracion (profiles_X_hasta_N)
-- Despues, la fila 35 empieza por 20261221182000 y la 40 trae los doce.
--
-- Como correrla: Supabase Studio > SQL Editor > pegar TODO > Run.
-- Es un solo SELECT: no escribe nada. La prueba
-- scripts/test-perfiles-largo-de-textos-sql.ts la corre dentro de una
-- transaccion READ ONLY para garantizarlo.
-- Devuelve una fila por comprobacion. Copiar el resultado completo (exportar
-- como CSV o Markdown) y pegarlo en la sesion.
--
-- Lo que NO imprime, a proposito: ningun texto de perfil ni de la metadata de
-- auth.users, ningun id y ningun correo. Solo conteos, largos, maximos,
-- percentiles, nombres de columnas, de CHECK, de indices, de triggers y de
-- funciones, la huella md5 del cuerpo de handle_new_user y el primer y ultimo
-- dia de la tabla.
-- =============================================================================
WITH
quien AS (
  SELECT current_user::text AS rol,
         (r.rolsuper OR r.rolbypassrls OR NOT c.relrowsecurity
          OR (pg_catalog.pg_has_role(current_user, c.relowner, 'USAGE')
              AND NOT c.relforcerowsecurity)) AS ve_todo
    FROM pg_catalog.pg_roles r
    CROSS JOIN pg_catalog.pg_class c
   WHERE r.rolname = current_user AND c.oid = 'public.profiles'::regclass
),
-- Topes propuestos: los de la app (updateProfileSchema), o con margen donde la
-- app no limita: telefono no lo escribe nadie hoy; categoria_negocio es el
-- slug de una categoria y seller_type vale casual o business; foto como la
-- imagen de una publicacion; el token de FCM mide unos 160, y su indice btree
-- (fila 43) ya no admite uno de mucho mas de 2700 bytes.
topes (n, columna, tope) AS (
  VALUES (10, 'nombre', 100), (11, 'display_name', 100), (12, 'nombre_negocio', 100),
         (13, 'bio', 500), (14, 'descripcion_negocio', 1000), (15, 'metodos_pago_aceptados', 500),
         (16, 'ubicacion', 200), (17, 'telefono', 30), (18, 'categoria_negocio', 50),
         (19, 'seller_type', 50), (20, 'foto', 2048), (21, 'fcm_token', 2048)
),
-- Un solo recorrido de la tabla. ::text por si alguna columna fuera un enum.
largos AS (
  SELECT v.columna, v.largo
    FROM public.profiles p
    CROSS JOIN LATERAL (VALUES
      ('nombre', char_length(p.nombre::text)),
      ('display_name', char_length(p.display_name::text)),
      ('nombre_negocio', char_length(p.nombre_negocio::text)),
      ('bio', char_length(p.bio::text)),
      ('descripcion_negocio', char_length(p.descripcion_negocio::text)),
      ('metodos_pago_aceptados', char_length(p.metodos_pago_aceptados::text)),
      ('ubicacion', char_length(p.ubicacion::text)),
      ('telefono', char_length(p.telefono::text)),
      ('categoria_negocio', char_length(p.categoria_negocio::text)),
      ('seller_type', char_length(p.seller_type::text)),
      ('foto', char_length(p.foto::text)),
      ('fcm_token', char_length(p.fcm_token::text))
    ) AS v (columna, largo)
),
por_columna AS (
  SELECT t.n, t.columna, t.tope,
         max(l.largo) AS maximo,
         percentile_disc(0.99) WITHIN GROUP (ORDER BY l.largo) AS p99,
         count(l.largo) FILTER (WHERE l.largo > t.tope) AS sobre
    FROM topes t
    LEFT JOIN largos l ON l.columna = t.columna
   GROUP BY t.n, t.columna, t.tope
),
tabla AS (
  SELECT count(*) AS filas, min(p.created_at) AS desde, max(p.created_at) AS hasta,
         -- El formulario del perfil y el onboarding rechazan una foto de mas
         -- de 500: quien la tenga no puede guardar su perfil.
         count(*) FILTER (WHERE char_length(p.foto::text) > 500) AS foto_sobre_500,
         -- Sin tope: los pone el alta (correo de auth.users, codigo de generate_user_id).
         coalesce(max(char_length(p.email::text)), 0) AS email_max,
         coalesce(max(char_length(p.user_id::text)), 0) AS user_id_max
    FROM public.profiles p
),
-- Lo que handle_new_user copia al registrarse: el nombre (full_name, o name si
-- no viene) y la foto (avatar_url). Con la migracion, el nombre se recorta a
-- 100 y una foto de mas de 2048 se deja vacia.
metadata AS (
  SELECT count(*) AS cuentas,
         coalesce(max(char_length(coalesce(u.raw_user_meta_data ->> 'full_name',
                                           u.raw_user_meta_data ->> 'name'))), 0) AS nombre_max,
         count(*) FILTER (WHERE char_length(coalesce(u.raw_user_meta_data ->> 'full_name',
                                                     u.raw_user_meta_data ->> 'name')) > 100) AS nombre_sobre,
         coalesce(max(char_length(u.raw_user_meta_data ->> 'avatar_url')), 0) AS foto_max,
         count(*) FILTER (WHERE char_length(u.raw_user_meta_data ->> 'avatar_url') > 2048) AS foto_sobre
    FROM auth.users u
),
columnas AS (
  SELECT a.attname::text AS nombre, a.attnum,
         pg_catalog.format_type(a.atttypid, a.atttypmod) AS tipo
    FROM pg_catalog.pg_attribute a
   WHERE a.attrelid = 'public.profiles'::regclass AND a.attnum > 0 AND NOT a.attisdropped
),
medidas AS (
  SELECT c.nombre, c.attnum, c.tipo FROM columnas c WHERE c.nombre IN (SELECT columna FROM topes)
),
-- Privilegios efectivos (de tabla o de columna) sobre las columnas medidas.
privilegios AS (
  SELECT has_table_privilege('authenticated', 'public.profiles', 'INSERT') AS insert_tabla,
         has_table_privilege('authenticated', 'public.profiles', 'UPDATE') AS update_tabla,
         (SELECT string_agg(m.nombre, ', ' ORDER BY m.attnum) FROM medidas m
           WHERE has_column_privilege('authenticated', 'public.profiles'::regclass, m.attnum, 'INSERT')) AS inserta_en,
         (SELECT string_agg(m.nombre, ', ' ORDER BY m.attnum) FROM medidas m
           WHERE has_column_privilege('authenticated', 'public.profiles'::regclass, m.attnum, 'UPDATE')) AS actualiza_en,
         (SELECT string_agg(m.nombre, ', ' ORDER BY m.attnum) FROM medidas m
           WHERE has_column_privilege('anon', 'public.profiles'::regclass, m.attnum, 'INSERT')
              OR has_column_privilege('anon', 'public.profiles'::regclass, m.attnum, 'UPDATE')) AS anon_escribe
),
-- El cuerpo de handle_new_user, con los espacios normalizados (el panel suele
-- guardar CRLF). Las huellas son las de las versiones del repo.
alta AS (
  SELECT f.prosecdef,
         replace(coalesce(array_to_string(f.proconfig, '; '), '(sin search_path)'), '=', ' ') AS config,
         md5(btrim(regexp_replace(f.prosrc, '\s+', ' ', 'g'))) AS huella
    FROM pg_catalog.pg_proc f
   WHERE f.oid = to_regprocedure('public.handle_new_user()')
),
-- Solo nombres y la funcion que llaman: los argumentos de un trigger pueden
-- guardar llaves (webhooks del Dashboard).
triggers_de_auth AS (
  SELECT string_agg(tg.tgname::text || ' -> ' || tg.tgfoid::regprocedure::text
                    || CASE WHEN tg.tgenabled = 'D' THEN ' (desactivado)' ELSE '' END,
                    ', ' ORDER BY tg.tgname::text COLLATE "C") AS lista
    FROM pg_catalog.pg_trigger tg
   WHERE tg.tgrelid = 'auth.users'::regclass AND NOT tg.tgisinternal
),
checks AS (
  SELECT string_agg(co.conname::text || CASE WHEN co.convalidated THEN '' ELSE ' (NOT VALID)' END,
                    ', ' ORDER BY co.conname::text COLLATE "C") AS lista
    FROM pg_catalog.pg_constraint co
   WHERE co.conrelid = 'public.profiles'::regclass AND co.contype = 'c'
),
-- Columnas medidas que ya aparecen dentro de un largo en algun CHECK.
con_tope AS (
  SELECT string_agg(m.nombre, ', ' ORDER BY m.attnum) AS lista
    FROM medidas m
   WHERE EXISTS (
     SELECT 1 FROM pg_catalog.pg_constraint co
      WHERE co.conrelid = 'public.profiles'::regclass AND co.contype = 'c'
        AND pg_catalog.pg_get_constraintdef(co.oid)
            ~* ('(char_length|length)\(\s*\(?\s*' || m.nombre || '\M'))
),
-- Disparan por orden alfabetico del nombre.
disparadores AS (
  SELECT string_agg(tg.tgname::text, ', ' ORDER BY tg.tgname::text COLLATE "C") AS lista
    FROM pg_catalog.pg_trigger tg
   WHERE tg.tgrelid = 'public.profiles'::regclass AND NOT tg.tgisinternal
     AND (tg.tgtype::int & 1) <> 0          -- FOR EACH ROW
     AND (tg.tgtype::int & 2) <> 0          -- BEFORE
     AND (tg.tgtype::int & (4 | 16)) <> 0   -- INSERT o UPDATE
),
-- Un indice btree no admite una entrada de mas de unos 2700 bytes: si alguna
-- columna medida tiene uno, ese es su tope real hoy.
indices AS (
  SELECT string_agg(ic.relname::text, ', ' ORDER BY ic.relname::text COLLATE "C") AS lista
    FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class ic ON ic.oid = i.indexrelid
   WHERE i.indrelid = 'public.profiles'::regclass
     AND EXISTS (SELECT 1 FROM medidas m WHERE m.attnum = ANY (i.indkey::int2[]))
)
SELECT n, comprobacion, resultado
  FROM (
    SELECT 1 AS n, 'corre como' AS comprobacion,
           q.rol || CASE WHEN q.ve_todo THEN ' (ve todas las filas de profiles)'
                         ELSE ' (NO ve todas las filas: la RLS recorta los conteos)' END AS resultado
      FROM quien q
    UNION ALL
    SELECT 2, 'profiles: filas y primer y ultimo dia',
           t.filas || ' filas; del ' || coalesce(to_char(t.desde, 'YYYY-MM-DD'), '-')
             || ' al ' || coalesce(to_char(t.hasta, 'YYYY-MM-DD'), '-')
      FROM tabla t
    UNION ALL
    SELECT 3, 'profiles: tamano en disco (tabla, indices y toast)',
           pg_catalog.pg_size_pretty(pg_catalog.pg_total_relation_size('public.profiles'))
    UNION ALL
    -- Cada migracion se busca por su numero o por su nombre (lo que sigue al
    -- numero en el archivo): apply-migration.mjs guarda los dos en el ledger, y
    -- el panel tambien cuando aplica como ella. El nombre no cambia si la
    -- migracion se renumera.
    SELECT 4, 'migracion perfiles_topes_de_largo (topes de perfiles) aplicada',
           CASE WHEN EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations
                              WHERE version = '20261221182000' OR name = 'perfiles_topes_de_largo')
                THEN 'si' ELSE 'no' END
    UNION ALL
    SELECT 5, 'contexto: migraciones publicaciones_topes_de_largo (topes de publicaciones) / mensajes_largo_y_ritmo (tope de messages) aplicadas',
           CASE WHEN EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations
                              WHERE version = '20261214010500' OR name = 'publicaciones_topes_de_largo')
                THEN 'si' ELSE 'no' END || ' / '
             || CASE WHEN EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations
                                   WHERE version = '20261214004500' OR name = 'mensajes_largo_y_ritmo')
                     THEN 'si' ELSE 'no' END
    UNION ALL
    SELECT c.n, c.columna || ': largo maximo / p99 / filas de mas de ' || c.tope,
           coalesce(c.maximo::text, '-') || ' / ' || coalesce(c.p99::text, '-') || ' / ' || c.sobre
      FROM por_columna c
    UNION ALL
    SELECT 22, 'contexto: foto de mas de 500, lo que rechaza la app (filas)', t.foto_sobre_500::text
      FROM tabla t
    UNION ALL
    SELECT 23, 'contexto, sin tope: email / user_id, largo maximo', t.email_max || ' / ' || t.user_id_max
      FROM tabla t
    UNION ALL
    SELECT 24, 'contexto: cuentas en auth.users', x.cuentas::text
      FROM metadata x
    UNION ALL
    SELECT 25, 'contexto: nombre en la metadata de auth.users, largo maximo / cuentas de mas de 100',
           x.nombre_max || ' / ' || x.nombre_sobre
      FROM metadata x
    UNION ALL
    SELECT 26, 'contexto: avatar_url en la metadata de auth.users, largo maximo / cuentas de mas de 2048',
           x.foto_max || ' / ' || x.foto_sobre
      FROM metadata x
    UNION ALL
    SELECT 30, 'tipos de las columnas medidas',
           coalesce((SELECT string_agg(m.nombre || ' ' || m.tipo, ', ' ORDER BY m.attnum) FROM medidas m), '(ninguna)')
    UNION ALL
    SELECT 31, 'authenticated: INSERT de tabla / UPDATE de tabla',
           CASE WHEN p.insert_tabla THEN 'SI' ELSE 'no' END || ' / ' || CASE WHEN p.update_tabla THEN 'SI' ELSE 'no' END
      FROM privilegios p
    UNION ALL
    SELECT 32, 'authenticated puede INSERT en (columnas medidas)', coalesce(p.inserta_en, '(ninguna)')
      FROM privilegios p
    UNION ALL
    SELECT 33, 'authenticated puede UPDATE en (columnas medidas)', coalesce(p.actualiza_en, '(ninguna)')
      FROM privilegios p
    UNION ALL
    SELECT 34, 'anon puede INSERT o UPDATE en (columnas medidas)', coalesce(p.anon_escribe, '(ninguna)')
      FROM privilegios p
    UNION ALL
    SELECT 35, 'handle_new_user: version del cuerpo / SECURITY DEFINER / config',
           coalesce((SELECT CASE a.huella
                              WHEN '28a174dc4196d2e31ffd410b821dec1b' THEN '20261221182000'
                              WHEN '6a7e518775b74a6e07a7b46dd6dd247b' THEN '20260714000001'
                              WHEN 'c2d5f44c1ae9e81d68d792cc5891f98d' THEN '20260327000002 (se traga los errores)'
                              WHEN 'cb52dcad99408530c195ff37f3e0d5a6' THEN '20260320000002'
                              ELSE 'otra (md5 ' || a.huella || ')'
                            END
                            || ' / ' || CASE WHEN a.prosecdef THEN 'si' ELSE 'NO' END
                            || ' / ' || a.config
                       FROM alta a), '(no existe)')
    UNION ALL
    SELECT 36, 'triggers de auth.users y su funcion', coalesce(x.lista, '(ninguno)')
      FROM triggers_de_auth x
    UNION ALL
    SELECT 40, 'CHECK de profiles', coalesce(c.lista, '(ninguno)') FROM checks c
    UNION ALL
    SELECT 41, 'columnas medidas que ya tienen un CHECK de largo', coalesce(c.lista, '(ninguna)') FROM con_tope c
    UNION ALL
    SELECT 42, 'triggers BEFORE INSERT o UPDATE de profiles, en orden de disparo',
           coalesce(d.lista, '(ninguno)')
      FROM disparadores d
    UNION ALL
    SELECT 43, 'indices sobre columnas medidas', coalesce(i.lista, '(ninguno)')
      FROM indices i
  ) filas
 ORDER BY n;
