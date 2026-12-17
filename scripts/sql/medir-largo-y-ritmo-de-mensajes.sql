-- =============================================================================
-- Medicion de SOLO LECTURA: largo de messages.texto y ritmo de mensajes por autor
--
-- Para que sirve: decidir con datos de produccion los dos topes que hoy solo
-- pone sendMessage (apps/web/app/(marketplace)/chat/actions.ts) y que un INSERT
-- directo por PostgREST con la sesion del usuario se salta:
--   1. Largo. sendMessage y el compositor cortan en 2000; la base no tiene
--      tope. El arreglo propuesto es CHECK (char_length(texto) <= 2000)
--      NOT VALID. Un CHECK NOT VALID no revisa las filas viejas, pero SI se
--      aplica a cualquier UPDATE de ellas: una sola fila vieja de mas de 2000
--      haria fallar mark_messages_as_read en su chat y la moderacion de esa
--      fila. La fila 10 tiene que dar 0.
--   2. Ritmo. sendMessage usa writeRateLimit de lib/rate-limit.ts: 30
--      escrituras por minuto y usuario, en Upstash, compartido con las demas
--      acciones de escritura. La base no tiene limite. Las filas 20 a 27 dan el
--      ritmo real por autor para fijar el tope con margen.
--
-- Como correrla: Supabase Studio > SQL Editor > pegar TODO > Run.
-- Es un solo SELECT: no escribe nada. La prueba
-- scripts/test-mensajes-largo-y-ritmo-sql.ts la corre dentro de una
-- transaccion READ ONLY para garantizarlo.
-- Devuelve una fila por comprobacion. Copiar el resultado completo (exportar
-- como CSV o Markdown) y pegarlo en la sesion.
--
-- Lo que NO imprime, a proposito: ningun texto de mensaje ni ningun id de
-- usuario o de chat. Solo conteos, largos, maximos, percentiles y el primer y
-- ultimo dia de la tabla.
--
-- Al leer el ritmo: mientras 20261206200000 no este aplicada (fila 35), el
-- cliente puede fijar created_at, y unas fechas inventadas juntan o separan
-- mensajes. La fila 28 cuenta las fechas imposibles.
-- =============================================================================
WITH
quien AS (
  SELECT current_user::text AS rol,
         (r.rolsuper OR r.rolbypassrls OR NOT c.relrowsecurity
          OR (pg_catalog.pg_has_role(current_user, c.relowner, 'USAGE')
              AND NOT c.relforcerowsecurity)) AS ve_todo
    FROM pg_catalog.pg_roles r
    CROSS JOIN pg_catalog.pg_class c
   WHERE r.rolname = current_user AND c.oid = 'public.messages'::regclass
),
base AS (
  SELECT m.autor_id, m.message_type::text AS tipo, m.created_at,
         char_length(m.texto) AS largo
    FROM public.messages m
),
largos AS (
  SELECT count(*) AS filas,
         count(*) FILTER (WHERE largo > 2000) AS mas_de_2000,
         count(DISTINCT autor_id) FILTER (WHERE largo > 2000) AS autores_mas_de_2000,
         count(*) FILTER (WHERE largo BETWEEN 1801 AND 2000) AS cerca_del_tope,
         min(created_at) AS desde,
         max(created_at) AS hasta
    FROM base
),
por_tipo AS (
  SELECT tipo, max(largo) AS largo_max,
         count(*) FILTER (WHERE largo > 2000) AS mas_de_2000
    FROM base
   GROUP BY tipo
),
percentiles AS (
  SELECT percentile_disc(0.5) WITHIN GROUP (ORDER BY largo) AS p50,
         percentile_disc(0.99) WITHIN GROUP (ORDER BY largo) AS p99,
         percentile_disc(0.999) WITHIN GROUP (ORDER BY largo) AS p999
    FROM base
   WHERE tipo = 'user_text'
),
-- Para cada mensaje, cuantos escribio su autor en la ventana que termina en
-- el (contando el mismo). Todos los tipos, como contaria el limite.
ventanas AS (
  SELECT b.autor_id,
         count(*) OVER (PARTITION BY b.autor_id ORDER BY b.created_at
                        RANGE BETWEEN interval '10 seconds' PRECEDING AND CURRENT ROW) AS en_10s,
         count(*) OVER (PARTITION BY b.autor_id ORDER BY b.created_at
                        RANGE BETWEEN interval '1 minute' PRECEDING AND CURRENT ROW) AS en_1m,
         count(*) OVER (PARTITION BY b.autor_id ORDER BY b.created_at
                        RANGE BETWEEN interval '1 hour' PRECEDING AND CURRENT ROW) AS en_1h,
         count(*) OVER (PARTITION BY b.autor_id ORDER BY b.created_at
                        RANGE BETWEEN interval '1 day' PRECEDING AND CURRENT ROW) AS en_1d
    FROM base b
   WHERE b.created_at IS NOT NULL
),
por_autor AS (
  SELECT autor_id, count(*) AS total,
         max(en_10s) AS max_10s, max(en_1m) AS max_1m,
         max(en_1h) AS max_1h, max(en_1d) AS max_1d
    FROM ventanas
   GROUP BY autor_id
),
ritmo AS (
  SELECT count(*) AS autores,
         coalesce(max(total), 0) AS max_total,
         coalesce(max(max_10s), 0) AS max_10s,
         coalesce(max(max_1m), 0) AS max_1m,
         coalesce(max(max_1h), 0) AS max_1h,
         coalesce(max(max_1d), 0) AS max_1d,
         count(*) FILTER (WHERE max_1m > 10) AS min_10,
         count(*) FILTER (WHERE max_1m > 20) AS min_20,
         count(*) FILTER (WHERE max_1m > 30) AS min_30,
         count(*) FILTER (WHERE max_1m > 60) AS min_60,
         count(*) FILTER (WHERE max_1h > 100) AS hora_100,
         count(*) FILTER (WHERE max_1h > 300) AS hora_300,
         count(*) FILTER (WHERE max_1h > 600) AS hora_600,
         percentile_disc(0.5) WITHIN GROUP (ORDER BY max_1m) AS p50_1m,
         percentile_disc(0.99) WITHIN GROUP (ORDER BY max_1m) AS p99_1m,
         percentile_disc(0.99) WITHIN GROUP (ORDER BY max_1h) AS p99_1h
    FROM por_autor
),
fechas AS (
  SELECT count(*) FILTER (WHERE m.created_at IS NULL) AS sin_fecha,
         count(*) FILTER (WHERE m.created_at > now() + interval '5 minutes') AS futuro,
         count(*) FILTER (WHERE m.created_at < c.created_at - interval '5 minutes') AS antes_del_chat
    FROM public.messages m
    LEFT JOIN public.chats c ON c.id = m.chat_id
),
columna AS (
  SELECT a.attname::text AS nombre, a.attnum
    FROM pg_catalog.pg_attribute a
   WHERE a.attrelid = 'public.messages'::regclass AND a.attnum > 0 AND NOT a.attisdropped
),
indices AS (
  SELECT string_agg(ic.relname::text || ' ' ||
           coalesce(substring(pg_catalog.pg_get_indexdef(i.indexrelid) FROM 'USING \w+ (.*)$'), '?'),
           '; ' ORDER BY ic.relname::text COLLATE "C") AS lista,
         coalesce(bool_or(
           i.indkey[0] = (SELECT attnum FROM columna WHERE nombre = 'autor_id')
           AND i.indkey[1] = (SELECT attnum FROM columna WHERE nombre = 'created_at')
           AND i.indpred IS NULL), false) AS hay_autor_fecha
    FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class ic ON ic.oid = i.indexrelid
   WHERE i.indrelid = 'public.messages'::regclass
),
checks AS (
  SELECT string_agg(co.conname::text || CASE WHEN co.convalidated THEN '' ELSE ' (NOT VALID)' END,
                    ', ' ORDER BY co.conname::text COLLATE "C") AS lista,
         coalesce(bool_or(pg_catalog.pg_get_constraintdef(co.oid) ~* 'length\(\s*texto'), false) AS tope_de_texto
    FROM pg_catalog.pg_constraint co
   WHERE co.conrelid = 'public.messages'::regclass AND co.contype = 'c'
),
-- Disparan por orden alfabetico del nombre. Solo nombres: los argumentos de
-- un trigger pueden guardar llaves (webhooks del Dashboard).
antes_de_insertar AS (
  SELECT string_agg(tg.tgname::text, ', ' ORDER BY tg.tgname::text COLLATE "C") AS lista
    FROM pg_catalog.pg_trigger tg
   WHERE tg.tgrelid = 'public.messages'::regclass AND NOT tg.tgisinternal
     AND (tg.tgtype::int & 1) <> 0   -- FOR EACH ROW
     AND (tg.tgtype::int & 2) <> 0   -- BEFORE
     AND (tg.tgtype::int & 4) <> 0   -- INSERT
),
precondicion AS (
  SELECT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations
                  WHERE version = '20261206200000') AS bloqueo_aplicada,
         has_column_privilege('authenticated', 'public.messages', 'created_at', 'INSERT') AS fija_created_at,
         (SELECT string_agg(nombre, ', ' ORDER BY attnum)
            FROM columna
           WHERE has_column_privilege('authenticated', 'public.messages'::regclass, attnum, 'INSERT')) AS inserta_en,
         CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = 'vicino_guard')
              THEN has_schema_privilege('authenticated', 'vicino_guard', 'USAGE')
         END AS usage_guard
)
SELECT n, comprobacion, resultado
  FROM (
    SELECT 1 AS n, 'corre como' AS comprobacion,
           q.rol || CASE WHEN q.ve_todo THEN ' (ve todas las filas de messages)'
                         ELSE ' (NO ve todas las filas: la RLS recorta los conteos)' END AS resultado
      FROM quien q
    UNION ALL
    SELECT 2, 'messages: filas y primer y ultimo dia',
           l.filas || ' filas; del ' || coalesce(to_char(l.desde, 'YYYY-MM-DD'), '-')
             || ' al ' || coalesce(to_char(l.hasta, 'YYYY-MM-DD'), '-')
      FROM largos l
    UNION ALL
    SELECT 3, 'messages: tamano en disco (tabla, indices y toast)',
           pg_catalog.pg_size_pretty(pg_catalog.pg_total_relation_size('public.messages'))
    UNION ALL
    SELECT 10, 'texto: filas con mas de 2000 caracteres', l.mas_de_2000::text
      FROM largos l
    UNION ALL
    SELECT 11, 'texto: filas con mas de 2000, por tipo',
           coalesce((SELECT string_agg(tipo || '=' || mas_de_2000, ', ' ORDER BY tipo COLLATE "C")
                       FROM por_tipo WHERE mas_de_2000 > 0), '(ninguna)')
    UNION ALL
    SELECT 12, 'texto: autores distintos con mas de 2000', l.autores_mas_de_2000::text
      FROM largos l
    UNION ALL
    SELECT 13, 'texto: largo maximo por tipo',
           coalesce((SELECT string_agg(tipo || '=' || coalesce(largo_max, 0), ', ' ORDER BY tipo COLLATE "C")
                       FROM por_tipo), '(sin mensajes)')
    UNION ALL
    SELECT 14, 'texto: filas de 1801 a 2000 caracteres', l.cerca_del_tope::text
      FROM largos l
    UNION ALL
    SELECT 15, 'texto: largo de user_text p50 / p99 / p99.9',
           coalesce(p.p50::text, '-') || ' / ' || coalesce(p.p99::text, '-') || ' / ' || coalesce(p.p999::text, '-')
      FROM percentiles p
    UNION ALL
    SELECT 20, 'ritmo: autores con mensajes / filas del autor con mas mensajes',
           r.autores || ' / ' || r.max_total
      FROM ritmo r
    UNION ALL
    SELECT 21, 'ritmo: maximo de un autor en 10 segundos', r.max_10s::text FROM ritmo r
    UNION ALL
    SELECT 22, 'ritmo: maximo de un autor en 1 minuto', r.max_1m::text FROM ritmo r
    UNION ALL
    SELECT 23, 'ritmo: maximo de un autor en 1 hora', r.max_1h::text FROM ritmo r
    UNION ALL
    SELECT 24, 'ritmo: maximo de un autor en 1 dia', r.max_1d::text FROM ritmo r
    UNION ALL
    SELECT 25, 'ritmo: autores que alguna vez pasaron de N en 1 minuto',
           '>10: ' || r.min_10 || ', >20: ' || r.min_20 || ', >30: ' || r.min_30 || ', >60: ' || r.min_60
      FROM ritmo r
    UNION ALL
    SELECT 26, 'ritmo: autores que alguna vez pasaron de N en 1 hora',
           '>100: ' || r.hora_100 || ', >300: ' || r.hora_300 || ', >600: ' || r.hora_600
      FROM ritmo r
    UNION ALL
    SELECT 27, 'ritmo: maximo por minuto de cada autor p50 / p99; por hora p99',
           coalesce(r.p50_1m::text, '-') || ' / ' || coalesce(r.p99_1m::text, '-')
             || '; ' || coalesce(r.p99_1h::text, '-')
      FROM ritmo r
    UNION ALL
    SELECT 28, 'fechas: filas sin fecha / en el futuro / anteriores a su chat',
           f.sin_fecha || ' / ' || f.futuro || ' / ' || f.antes_del_chat
      FROM fechas f
    UNION ALL
    SELECT 30, 'indices de messages', coalesce(i.lista, '(ninguno)') FROM indices i
    UNION ALL
    SELECT 31, 'indice que empieza por (autor_id, created_at)',
           CASE WHEN i.hay_autor_fecha THEN 'si' ELSE 'no' END
      FROM indices i
    UNION ALL
    SELECT 32, 'CHECK de messages', coalesce(c.lista, '(ninguno)') FROM checks c
    UNION ALL
    SELECT 33, 'algun CHECK ya limita el largo de texto',
           CASE WHEN c.tope_de_texto THEN 'si' ELSE 'no' END
      FROM checks c
    UNION ALL
    SELECT 34, 'triggers BEFORE INSERT de messages, en orden de disparo',
           coalesce(a.lista, '(ninguno)')
      FROM antes_de_insertar a
    UNION ALL
    SELECT 35, 'migracion 20261206200000 (bloqueo y permisos) aplicada',
           CASE WHEN p.bloqueo_aplicada THEN 'si' ELSE 'no' END
      FROM precondicion p
    UNION ALL
    SELECT 36, 'authenticated puede fijar messages.created_at (el limite necesita no)',
           CASE WHEN p.fija_created_at THEN 'SI' ELSE 'no' END
      FROM precondicion p
    UNION ALL
    SELECT 37, 'messages: authenticated puede INSERT en', coalesce(p.inserta_en, '(ninguna)')
      FROM precondicion p
    UNION ALL
    SELECT 38, 'esquema vicino_guard: USAGE de authenticated',
           CASE p.usage_guard WHEN true THEN 'si' WHEN false THEN 'no' ELSE '(no existe)' END
      FROM precondicion p
  ) filas
 ORDER BY n;
