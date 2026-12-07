-- =============================================================================
-- Auditoria de SOLO LECTURA: permisos del chat en produccion (chats, messages)
--
-- Para que sirve: confirmar contra el ACL real los huecos del chat del informe
-- del 6-dic-2026 y medir si alguien los ha usado:
--   1. un bloqueo no frena los mensajes en un chat que ya existia;
--   2. authenticated conserva el INSERT de tabla en chats;
--   3. messages conserva los privilegios de tabla por defecto (columnas forjables);
--   4. authenticated puede actualizar chats.updated_at.
--
-- Como correrla: Supabase Studio > SQL Editor > pegar TODO > Run.
-- Es un solo SELECT: no escribe nada. La prueba
-- scripts/test-chat-bloqueo-y-permisos-sql.ts la corre dentro de una
-- transaccion READ ONLY para garantizarlo.
-- Devuelve una fila por comprobacion. Copiar el resultado completo (boton de
-- exportar del resultado, como CSV o Markdown) y pegarlo en la sesion.
-- Antes de aplicar 20261206200000, 'funciones esperadas que NO existen' lista
-- sus dos funciones nuevas (guard_message_block_insert y
-- mensaje_entre_bloqueados): es lo esperado.
--
-- Lo que NO imprime, a proposito:
--   * argumentos de triggers ni pg_get_triggerdef: los webhooks del Dashboard
--     guardaban ahi la llave service_role;
--   * el cuerpo de ninguna funcion: de cada una salen solo banderas si/no
--     calculadas dentro de la base;
--   * datos de usuarios: de las tablas solo salen conteos.
-- =============================================================================
WITH
tablas AS (
  SELECT c.oid, c.relname::text AS tabla, c.relrowsecurity AS rls,
         c.relforcerowsecurity AS rls_forzado, c.relacl::text AS acl
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace ns ON ns.oid = c.relnamespace
  WHERE ns.nspname = 'public' AND c.relname IN ('chats', 'messages')
),
columnas AS (
  SELECT t.oid, t.tabla, a.attnum, a.attname::text AS columna,
         pg_catalog.format_type(a.atttypid, a.atttypmod) AS tipo,
         a.attnotnull AS no_nulo,
         pg_catalog.pg_get_expr(d.adbin, d.adrelid) AS por_defecto,
         a.attacl::text AS acl
  FROM tablas t
  JOIN pg_catalog.pg_attribute a
    ON a.attrelid = t.oid AND a.attnum > 0 AND NOT a.attisdropped
  LEFT JOIN pg_catalog.pg_attrdef d
    ON d.adrelid = a.attrelid AND d.adnum = a.attnum
),
disparadores AS (
  SELECT t.tabla, tg.tgname::text AS nombre, tg.tgtype::int AS tipo,
         tg.tgenabled::text AS estado, tg.tgnargs::int AS n_args,
         ns.nspname::text || '.' || p.proname::text || '(' ||
           pg_catalog.oidvectortypes(p.proargtypes) || ')' AS funcion,
         p.prosecdef AS definer,
         r.rolname::text AS dueno, (r.rolsuper OR r.rolbypassrls) AS dueno_salta_rls,
         p.prosrc AS fuente
  FROM tablas t
  JOIN pg_catalog.pg_trigger tg ON tg.tgrelid = t.oid AND NOT tg.tgisinternal
  JOIN pg_catalog.pg_proc p ON p.oid = tg.tgfoid
  JOIN pg_catalog.pg_namespace ns ON ns.oid = p.pronamespace
  JOIN pg_catalog.pg_roles r ON r.oid = p.proowner
),
funciones_esperadas(nombre) AS (
  VALUES ('public.increment_unread_count'), ('public.unhide_chat_on_new_message'),
         ('public.guard_chat_personal_state_update'), ('public.call_send_push_on_message'),
         ('public.mark_messages_as_read'), ('public.get_or_create_chat'),
         ('public.iniciar_conversacion'), ('vicino_guard.bloqueados_conmigo'),
         ('vicino_guard.cuenta_suspendida'), ('public.guard_message_block_insert'),
         ('vicino_guard.mensaje_entre_bloqueados')
),
funciones AS (
  SELECT ns.nspname::text || '.' || p.proname::text AS nombre,
         ns.nspname::text || '.' || p.proname::text || '(' ||
           pg_catalog.oidvectortypes(p.proargtypes) || ')' AS firma, p.oid,
         p.prosecdef AS definer, p.proconfig,
         r.rolname::text AS dueno, (r.rolsuper OR r.rolbypassrls) AS dueno_salta_rls,
         p.prosrc AS fuente
  FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace ns ON ns.oid = p.pronamespace
  JOIN pg_catalog.pg_roles r ON r.oid = p.proowner
  WHERE ns.nspname::text || '.' || p.proname::text IN (SELECT nombre FROM funciones_esperadas)
),
migraciones_clave(version) AS (
  VALUES ('20260827110000'), ('20260912100000'), ('20260912120000'),
         ('20260912310000'), ('20260925010000'), ('20261015164501'),
         ('20261023010000'), ('20261024181849'), ('20261202120000'),
         ('20261206200000')
),
bloqueos_en_chat AS (
  SELECT c.id AS chat_id, b.blocker_id, b.blocked_id, b.created_at AS bloqueado_en
  FROM public.chats c
  JOIN public.user_blocks b
    ON (b.blocker_id = c.comprador_id AND b.blocked_id = c.vendedor_id)
    OR (b.blocker_id = c.vendedor_id AND b.blocked_id = c.comprador_id)
),
filas(n, comprobacion, resultado) AS (
  -- 1. Migraciones y roles --------------------------------------------------
  SELECT 1, 'migraciones aplicadas (total; ultima)',
         (SELECT count(*)::text || '; ' || coalesce(max(version), '-')
            FROM supabase_migrations.schema_migrations)
  UNION ALL
  SELECT 2, 'migraciones clave del chat',
         (SELECT string_agg(m.version || '=' ||
                   CASE WHEN EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations s
                                     WHERE s.version = m.version)
                        THEN 'si' ELSE 'NO' END, ', ' ORDER BY m.version)
            FROM migraciones_clave m)
  UNION ALL
  SELECT 3, 'roles: saltan RLS?',
         (SELECT string_agg(rolname::text || '=' || rolbypassrls::text, ', ' ORDER BY rolname)
            FROM pg_catalog.pg_roles WHERE rolname IN ('anon', 'authenticated'))
  UNION ALL
  SELECT 4, 'privilegios por defecto en public (tablas)',
         coalesce((SELECT string_agg(pg_catalog.pg_get_userbyid(d.defaclrole)::text || ': ' ||
                                     d.defaclacl::text, '; ')
                     FROM pg_catalog.pg_default_acl d
                     JOIN pg_catalog.pg_namespace ns ON ns.oid = d.defaclnamespace
                    WHERE ns.nspname = 'public' AND d.defaclobjtype = 'r'), '(ninguno)')
  UNION ALL
  SELECT 5, 'esquema vicino_guard: USAGE',
         coalesce((SELECT 'anon=' || pg_catalog.has_schema_privilege('anon', ns.oid, 'USAGE')::text ||
                          ', authenticated=' || pg_catalog.has_schema_privilege('authenticated', ns.oid, 'USAGE')::text ||
                          ', service_role=' || pg_catalog.has_schema_privilege('service_role', ns.oid, 'USAGE')::text
                     FROM pg_catalog.pg_namespace ns WHERE ns.nspname = 'vicino_guard'), '(no existe)')

  -- 2. Tablas: RLS y privilegios de tabla -----------------------------------
  UNION ALL
  SELECT 10, t.tabla || ': RLS activo / forzado', t.rls::text || ' / ' || t.rls_forzado::text
  FROM tablas t
  UNION ALL
  SELECT 11, t.tabla || ': ACL de tabla', coalesce(t.acl, '(sin ACL explicito)')
  FROM tablas t
  UNION ALL
  SELECT 12, t.tabla || ': privilegios de TABLA',
         (SELECT string_agg(rol || ' ' || priv || '=' ||
                   CASE WHEN pg_catalog.has_table_privilege(rol, t.oid, priv) THEN 'SI' ELSE 'no' END,
                   ', ' ORDER BY rol, priv)
            FROM unnest(ARRAY['anon', 'authenticated']) AS rol
            CROSS JOIN unnest(ARRAY['DELETE', 'INSERT', 'SELECT', 'TRUNCATE', 'UPDATE']) AS priv)
  FROM tablas t

  -- 3. Columnas: DDL real y privilegios efectivos ---------------------------
  UNION ALL
  SELECT 20, c.tabla || ': columnas (tipo, not null, default)',
         string_agg(c.columna || ' ' || c.tipo ||
                    CASE WHEN c.no_nulo THEN ' not null' ELSE '' END ||
                    coalesce(' default ' || c.por_defecto, ''), '; ' ORDER BY c.attnum)
  FROM columnas c GROUP BY c.tabla
  UNION ALL
  SELECT 21, c.tabla || ': authenticated puede INSERT en',
         coalesce(string_agg(c.columna, ', ' ORDER BY c.attnum)
                    FILTER (WHERE pg_catalog.has_column_privilege('authenticated', c.oid, c.attnum, 'INSERT')),
                  '(ninguna)')
  FROM columnas c GROUP BY c.tabla
  UNION ALL
  SELECT 22, c.tabla || ': authenticated puede UPDATE en',
         coalesce(string_agg(c.columna, ', ' ORDER BY c.attnum)
                    FILTER (WHERE pg_catalog.has_column_privilege('authenticated', c.oid, c.attnum, 'UPDATE')),
                  '(ninguna)')
  FROM columnas c GROUP BY c.tabla
  UNION ALL
  SELECT 23, c.tabla || ': anon puede INSERT o UPDATE en',
         coalesce(string_agg(c.columna, ', ' ORDER BY c.attnum)
                    FILTER (WHERE pg_catalog.has_column_privilege('anon', c.oid, c.attnum, 'INSERT')
                               OR pg_catalog.has_column_privilege('anon', c.oid, c.attnum, 'UPDATE')),
                  '(ninguna)')
  FROM columnas c GROUP BY c.tabla
  UNION ALL
  SELECT 24, c.tabla || ': grants por columna (attacl)',
         coalesce(string_agg(c.columna || ' ' || c.acl, '; ' ORDER BY c.attnum)
                    FILTER (WHERE c.acl IS NOT NULL),
                  '(ninguno)')
  FROM columnas c GROUP BY c.tabla
  UNION ALL
  SELECT 25, t.tabla || ': CHECK',
         coalesce((SELECT string_agg(co.conname::text || ': ' || pg_catalog.pg_get_constraintdef(co.oid),
                                     '; ' ORDER BY co.conname)
                     FROM pg_catalog.pg_constraint co
                    WHERE co.conrelid = t.oid AND co.contype = 'c'), '(ninguno)')
  FROM tablas t

  -- 4. Policies -------------------------------------------------------------
  UNION ALL
  SELECT 30, 'policy ' || p.tablename::text || ' / ' || p.policyname::text,
         p.cmd || ' ' || p.permissive || ' TO ' || array_to_string(p.roles, ',') ||
         ' | USING: ' || coalesce(p.qual, '-') || ' | CHECK: ' || coalesce(p.with_check, '-')
  FROM pg_catalog.pg_policies p
  WHERE p.schemaname = 'public' AND p.tablename IN ('chats', 'messages')

  -- 5. Triggers: tipo, funcion y banderas (sin argumentos ni definicion) ------
  UNION ALL
  SELECT 40, 'trigger ' || d.tabla || ' / ' || d.nombre,
         CASE WHEN (d.tipo & 2) = 2 THEN 'BEFORE'
              WHEN (d.tipo & 64) = 64 THEN 'INSTEAD OF' ELSE 'AFTER' END || ' ' ||
         concat_ws(' OR ',
           CASE WHEN (d.tipo & 4) = 4 THEN 'INSERT' END,
           CASE WHEN (d.tipo & 16) = 16 THEN 'UPDATE' END,
           CASE WHEN (d.tipo & 8) = 8 THEN 'DELETE' END,
           CASE WHEN (d.tipo & 32) = 32 THEN 'TRUNCATE' END) || ' ' ||
         CASE WHEN (d.tipo & 1) = 1 THEN 'ROW' ELSE 'STATEMENT' END ||
         ' | ' || d.funcion || ' | estado ' || d.estado || ' | args ' || d.n_args::text ||
         ' | definer ' || d.definer::text || ' | dueno ' || d.dueno ||
         ' salta_rls ' || d.dueno_salta_rls::text ||
         ' | toca: created_at=' || (d.fuente ~* 'created_at')::text ||
         ' updated_at=' || (d.fuente ~* 'updated_at')::text ||
         ' bloqueos=' || (d.fuente ~* 'user_blocks|bloquead')::text ||
         ' is_hidden=' || (d.fuente ~* 'is_hidden')::text
  FROM disparadores d

  -- 6. Funciones del chat: modo, dueno, EXECUTE y banderas ------------------
  UNION ALL
  SELECT 50, 'funcion ' || f.firma,
         'definer ' || f.definer::text || ' | dueno ' || f.dueno ||
         ' salta_rls ' || f.dueno_salta_rls::text ||
         ' | config ' || coalesce(array_to_string(f.proconfig, ','), '-') ||
         ' | EXECUTE anon=' || pg_catalog.has_function_privilege('anon', f.oid, 'EXECUTE')::text ||
         ' authenticated=' || pg_catalog.has_function_privilege('authenticated', f.oid, 'EXECUTE')::text ||
         ' service_role=' || pg_catalog.has_function_privilege('service_role', f.oid, 'EXECUTE')::text ||
         ' | toca: updated_at=' || (f.fuente ~* 'updated_at')::text ||
         ' bloqueos=' || (f.fuente ~* 'user_blocks|bloquead')::text ||
         ' is_hidden=' || (f.fuente ~* 'is_hidden')::text ||
         ' to_jsonb(NEW)=' || (f.fuente ~* 'to_jsonb\s*\(\s*new\s*\)')::text
  FROM funciones f
  UNION ALL
  SELECT 51, 'funciones esperadas que NO existen',
         coalesce((SELECT string_agg(e.nombre, ', ' ORDER BY e.nombre)
                     FROM funciones_esperadas e
                    WHERE NOT EXISTS (SELECT 1 FROM funciones f WHERE f.nombre = e.nombre)),
                  '(ninguna)')
  UNION ALL
  SELECT 52, 'funciones que hacen INSERT, UPDATE o DELETE en chats o messages',
         coalesce((SELECT string_agg(ns.nspname::text || '.' || p.proname::text ||
                            CASE WHEN p.prosecdef THEN ' (definer)' ELSE ' (invoker)' END,
                            ', ' ORDER BY ns.nspname, p.proname)
                     FROM pg_catalog.pg_proc p
                     JOIN pg_catalog.pg_namespace ns ON ns.oid = p.pronamespace
                    WHERE ns.nspname NOT IN ('pg_catalog', 'information_schema')
                      AND p.prosrc ~* '(insert\s+into|update|delete\s+from)\s+(public\.)?(chats|messages)\M'),
                  '(ninguna)')

  -- 7. Uso: conteos, sin datos de usuarios ----------------------------------
  UNION ALL
  SELECT 80, 'uso: chats con bloqueo entre sus dos participantes',
         (SELECT count(DISTINCT chat_id)::text FROM bloqueos_en_chat)
  -- 81 y 82 miden el hueco 1: solo mensajes de usuario ('user_text'). Los de
  -- sistema (venta, intencion de compra) los escriben RPC con su propia regla
  -- de bloqueo. Desde 20261023010000 la policy obliga a 'user_text' en todo
  -- INSERT directo del cliente: desde entonces no se escapa nada. Antes si
  -- podia: el cliente escribia directo otro tipo ('sale_confirmed' sobre una
  -- venta cerrada hasta esa fecha; cualquiera antes de 20260912300000).
  UNION ALL
  SELECT 81, 'uso: mensajes de usuario del bloqueado escritos despues del bloqueo',
         (SELECT count(*)::text FROM public.messages m
           WHERE m.message_type = 'user_text'
             AND EXISTS (SELECT 1 FROM bloqueos_en_chat b
                          WHERE b.chat_id = m.chat_id AND m.autor_id = b.blocked_id
                            AND m.created_at > b.bloqueado_en))
  UNION ALL
  SELECT 82, 'uso: mensajes de usuario del que bloqueo escritos despues del bloqueo',
         (SELECT count(*)::text FROM public.messages m
           WHERE m.message_type = 'user_text'
             AND EXISTS (SELECT 1 FROM bloqueos_en_chat b
                          WHERE b.chat_id = m.chat_id AND m.autor_id = b.blocker_id
                            AND m.created_at > b.bloqueado_en))
  UNION ALL
  SELECT 83, 'uso: mensajes con fecha futura (mas de 5 min)',
         (SELECT count(*)::text FROM public.messages
           WHERE created_at > now() + interval '5 minutes')
  UNION ALL
  SELECT 84, 'uso: mensajes con fecha anterior a su chat (mas de 1 min)',
         (SELECT count(*)::text FROM public.messages m
            JOIN public.chats c ON c.id = m.chat_id
           WHERE m.created_at < c.created_at - interval '1 minute')
  UNION ALL
  SELECT 85, 'uso: chats con updated_at futuro (mas de 5 min)',
         (SELECT count(*)::text FROM public.chats
           WHERE updated_at > now() + interval '5 minutes')
  UNION ALL
  SELECT 86, 'uso: mensajes totales / ocultos (is_hidden)',
         (SELECT count(*)::text || ' / ' || (count(*) FILTER (WHERE is_hidden))::text
            FROM public.messages)
)
SELECT n, comprobacion, resultado
FROM filas
ORDER BY n, comprobacion;
