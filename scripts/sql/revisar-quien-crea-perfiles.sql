-- =============================================================================
-- Revision de SOLO LECTURA: quien puede crear filas en profiles
--
-- Para que sirve: ver en produccion, antes y despues de
-- 20261206235517_el_cliente_no_crea_perfiles, si authenticated todavia puede
-- crear su propia fila de profiles por PostgREST. Antes de esa migracion, la
-- politica «Allow trigger insert profiles» solo exige auth.uid() = id, y
-- authenticated tiene INSERT en 23 columnas (20260826171000 y 20260826250000),
-- entre ellas email, user_id, username, es_vendedor, has_seen_onboarding y
-- created_at. Una cuenta sin perfil podria crearse uno a su gusto, sin pasar
-- por los RPC que validan.
--
-- Antes de aplicar, lo que la migracion da por hecho:
--   - fila 4: «no / 23» y la fila 5 con las 23 columnas del repo;
--   - fila 10: la politica de INSERT es la del repo («... / si»);
--   - fila 15: handle_new_user es SECURITY DEFINER y su dueno salta la RLS;
--   - fila 25: «(ninguno)». Si nombra una vista o una regla, la migracion se
--     niega: por ahi el cliente escribe en profiles con los permisos de otro.
-- Despues de aplicar: fila 2 «si»; filas 4 a 7 en «no», «(ninguna)» o
-- «no / no»; fila 10 «(no existe)», fila 11 «(ninguna)» y fila 25
-- «(ninguno)». La fila 25 conviene volver a mirarla si alguien crea una vista
-- sobre profiles desde el panel: una vista nueva no pasa por la migracion.
-- Las filas 17 a 24 son contexto: no tienen por que dar 0.
--
-- Como correrla: Supabase Studio > SQL Editor > pegar TODO > Run.
-- Es un solo SELECT: no escribe nada. La prueba
-- scripts/test-el-cliente-no-crea-perfiles-sql.ts la corre dentro de una
-- transaccion READ ONLY para garantizarlo.
--
-- Lo que NO imprime, a proposito: ningun id, correo, nombre ni texto de
-- perfil o de cuenta. Solo conteos, nombres de columnas, de roles, de
-- politicas, de triggers y de funciones, y la huella md5 del cuerpo de
-- handle_new_user. Tampoco imprime ACL crudas ni expresiones con signo igual.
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
tabla AS (
  SELECT pg_catalog.pg_get_userbyid(c.relowner)::text AS dueno,
         c.relowner, c.relacl, c.relrowsecurity, c.relforcerowsecurity
    FROM pg_catalog.pg_class c
   WHERE c.oid = 'public.profiles'::regclass
),
columnas AS (
  SELECT a.attname::text AS nombre, a.attnum, a.attacl
    FROM pg_catalog.pg_attribute a
   WHERE a.attrelid = 'public.profiles'::regclass AND a.attnum > 0 AND NOT a.attisdropped
),
-- Privilegios efectivos de INSERT: de tabla o de columna, con herencia y PUBLIC.
privilegios AS (
  SELECT has_table_privilege('authenticated', 'public.profiles', 'INSERT') AS auth_tabla,
         has_any_column_privilege('authenticated', 'public.profiles', 'INSERT') AS auth_efectivo,
         (SELECT count(*) FROM columnas c
           WHERE has_column_privilege('authenticated', 'public.profiles'::regclass, c.attnum, 'INSERT')) AS auth_n,
         (SELECT string_agg(c.nombre, ', ' ORDER BY c.attnum) FROM columnas c
           WHERE has_column_privilege('authenticated', 'public.profiles'::regclass, c.attnum, 'INSERT')) AS auth_columnas,
         has_any_column_privilege('anon', 'public.profiles', 'INSERT') AS anon_efectivo,
         has_table_privilege('service_role', 'public.profiles', 'INSERT') AS service_tabla
),
-- INSERT concedido de forma explicita a PUBLIC (grantee 0), en la tabla o en
-- alguna columna. has_*_privilege no acepta PUBLIC como rol en todas las
-- versiones; las ACL si lo dicen. Una ACL nula es la de por defecto: se lee
-- con acldefault, como information_schema ('{}' no sirve: aclexplode lo
-- rechaza por no tener dimension).
publico AS (
  SELECT EXISTS (
           SELECT 1 FROM tabla t, aclexplode(coalesce(t.relacl, acldefault('r', t.relowner))) x
            WHERE x.grantee = 0 AND x.privilege_type = 'INSERT')
      OR EXISTS (
           SELECT 1 FROM tabla t, columnas c, aclexplode(coalesce(c.attacl, acldefault('c', t.relowner))) x
            WHERE x.grantee = 0 AND x.privilege_type = 'INSERT') AS inserta
),
-- Quien concedio los INSERT de columna de authenticated: el REVOKE de la
-- migracion solo quita los que concedio el dueno de la tabla.
concedentes AS (
  SELECT string_agg(DISTINCT pg_catalog.pg_get_userbyid(x.grantor)::text, ', '
                    ORDER BY pg_catalog.pg_get_userbyid(x.grantor)::text) AS lista
    FROM tabla t, columnas c, aclexplode(coalesce(c.attacl, acldefault('c', t.relowner))) x
   WHERE x.grantee = 'authenticated'::regrole AND x.privilege_type = 'INSERT'
),
-- Otros privilegios de TABLA de authenticated (contexto; la migracion no los toca).
otros AS (
  SELECT string_agg(p.priv, ', ' ORDER BY p.orden) AS lista
    FROM (VALUES (1, 'SELECT'), (2, 'UPDATE'), (3, 'DELETE'), (4, 'TRUNCATE'),
                 (5, 'REFERENCES'), (6, 'TRIGGER')) AS p (orden, priv)
   WHERE has_table_privilege('authenticated', 'public.profiles', p.priv)
),
politicas AS (
  SELECT pol.polname::text AS nombre,
         CASE pol.polcmd WHEN 'r' THEN 'SELECT' WHEN 'a' THEN 'INSERT' WHEN 'w' THEN 'UPDATE'
                         WHEN 'd' THEN 'DELETE' ELSE 'ALL' END AS comando,
         pol.polcmd, pol.polpermissive, pol.polroles,
         pol.polqual IS NULL AS sin_using,
         pg_catalog.pg_get_expr(pol.polwithcheck, pol.polrelid) AS con_check,
         (SELECT string_agg(z.rol, ', ' ORDER BY z.rol COLLATE "C")
            FROM (SELECT CASE WHEN rid = 0 THEN 'public' ELSE pg_catalog.pg_get_userbyid(rid)::text END AS rol
                    FROM unnest(pol.polroles) AS rid) z) AS roles
    FROM pg_catalog.pg_policy pol
   WHERE pol.polrelid = 'public.profiles'::regclass
),
-- La politica que la migracion quita, comparada con su definicion del repo
-- (20260320000002, reescrita en 20260602000001).
politica_insert AS (
  SELECT p.comando || ' / ' || p.roles || ' / '
         || CASE WHEN p.polpermissive THEN 'permisiva' ELSE 'RESTRICTIVA' END || ' / '
         || CASE WHEN p.polcmd = 'a' AND p.polpermissive AND p.sin_using
                      AND p.polroles = ARRAY['authenticated'::regrole::oid]
                      AND p.con_check = '(( SELECT auth.uid() AS uid) = id)'
                 THEN 'si'
                 ELSE 'NO (md5 de su WITH CHECK ' || coalesce(md5(p.con_check), '-') || ')' END AS resumen
    FROM politicas p
   WHERE p.nombre = 'Allow trigger insert profiles'
),
-- tgtype: 1 FOR EACH ROW, 2 BEFORE, 4 INSERT, 16 UPDATE.
disparadores AS (
  SELECT tg.tgname::text AS nombre, tg.tgtype::int AS tipo, tg.tgenabled
    FROM pg_catalog.pg_trigger tg
   WHERE tg.tgrelid = 'public.profiles'::regclass AND NOT tg.tgisinternal
),
-- El cuerpo de handle_new_user, con los espacios normalizados (el panel suele
-- guardar CRLF). Las huellas son las de las versiones del repo.
alta AS (
  SELECT f.prosecdef,
         pg_catalog.pg_get_userbyid(f.proowner)::text AS dueno,
         md5(btrim(regexp_replace(f.prosrc, '\s+', ' ', 'g'))) AS huella,
         -- Lo que hace falta para que el alta inserte aunque profiles no tenga
         -- politica de INSERT: que su dueno pueda insertar y se salte la RLS.
         (has_table_privilege(f.proowner, 'public.profiles', 'INSERT')
          AND (r.rolsuper OR r.rolbypassrls
               OR (pg_catalog.pg_has_role(f.proowner, t.relowner, 'USAGE') AND NOT t.relforcerowsecurity)))
           AS salta_rls
    FROM pg_catalog.pg_proc f
    JOIN pg_catalog.pg_roles r ON r.oid = f.proowner
    CROSS JOIN tabla t
   WHERE f.oid = to_regprocedure('public.handle_new_user()')
),
-- Vistas y reglas por las que anon o authenticated escriben en profiles con
-- los permisos de otro. Una vista sin security_invoker comprueba profiles con
-- los privilegios y la RLS de SU dueno, no con los de quien escribe en ella; una
-- regla, con los del dueno de su tabla. Si el cliente puede escribir en ellas,
-- quitarle el INSERT de profiles no basta. Cuentan las vistas que leen profiles
-- directamente o a traves de otra vista (aunque solo la lean en una
-- subconsulta: mejor de mas que de menos) y las reglas de UPDATE, INSERT o
-- DELETE de cualquier otra tabla que la nombren. El privilegio del cliente
-- cuenta sea de tabla o de alguna columna; DELETE solo existe de tabla. Solo
-- nombres.
por_otro AS (
  WITH RECURSIVE sobre (oid) AS (
    SELECT 'public.profiles'::regclass::oid
    UNION
    SELECT r.ev_class
      FROM sobre s
      JOIN pg_catalog.pg_depend d
        ON d.refclassid = 'pg_catalog.pg_class'::regclass AND d.refobjid = s.oid
       AND d.classid = 'pg_catalog.pg_rewrite'::regclass
      JOIN pg_catalog.pg_rewrite r ON r.oid = d.objid AND r.ev_type = '1'
  ),
  -- pg_relation_is_updatable da los eventos que la vista admite: 8 INSERT,
  -- 4 UPDATE, 16 DELETE (los mismos bits que usa information_schema).
  caminos AS (
    SELECT 'vista ' || n.nspname || '.' || c.relname AS camino,
           (SELECT string_agg(e.op, ', ' ORDER BY e.orden)
              FROM (VALUES (1, 'INSERT', 8), (2, 'UPDATE', 4), (3, 'DELETE', 16)) AS e (orden, op, bit)
             WHERE (pg_catalog.pg_relation_is_updatable(c.oid, false) & e.bit) = e.bit
               AND CASE e.op
                     WHEN 'DELETE' THEN has_table_privilege('anon', c.oid, 'DELETE')
                                        OR has_table_privilege('authenticated', c.oid, 'DELETE')
                     ELSE has_any_column_privilege('anon', c.oid, e.op)
                          OR has_any_column_privilege('authenticated', c.oid, e.op)
                   END) AS ops
      FROM sobre s
      JOIN pg_catalog.pg_class c ON c.oid = s.oid AND c.relkind = 'v'
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
     WHERE NOT coalesce((SELECT o.option_value::boolean
                           FROM pg_catalog.pg_options_to_table(c.reloptions) o
                          WHERE o.option_name = 'security_invoker'), false)
    UNION ALL
    SELECT 'regla ' || r.rulename || ' en ' || n.nspname || '.' || c.relname,
           CASE WHEN CASE e.op
                       WHEN 'DELETE' THEN has_table_privilege('anon', c.oid, 'DELETE')
                                          OR has_table_privilege('authenticated', c.oid, 'DELETE')
                       ELSE has_any_column_privilege('anon', c.oid, e.op)
                            OR has_any_column_privilege('authenticated', c.oid, e.op)
                     END THEN e.op END
      FROM pg_catalog.pg_rewrite r
      JOIN (VALUES ('2', 'UPDATE'), ('3', 'INSERT'), ('4', 'DELETE')) AS e (tipo, op)
        ON e.tipo = r.ev_type::text
      JOIN pg_catalog.pg_class c ON c.oid = r.ev_class
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
     WHERE r.ev_class <> 'public.profiles'::regclass
       AND EXISTS (SELECT 1 FROM pg_catalog.pg_depend d
                    WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass AND d.objid = r.oid
                      AND d.refclassid = 'pg_catalog.pg_class'::regclass
                      AND d.refobjid = 'public.profiles'::regclass)
  )
  SELECT string_agg(k.camino || ' (' || k.ops || ')', ', ' ORDER BY k.camino COLLATE "C") AS lista
    FROM caminos k
   WHERE k.ops IS NOT NULL
),
-- Funciones fuera del catalogo cuyo cuerpo inserta en profiles. Solo nombres.
inserta_en_profiles AS (
  SELECT string_agg(n.nspname || '.' || f.proname
                    || CASE WHEN f.prosecdef THEN ' (definer)' ELSE ' (invoker)' END,
                    ', ' ORDER BY n.nspname, f.proname) AS lista
    FROM pg_catalog.pg_proc f
    JOIN pg_catalog.pg_namespace n ON n.oid = f.pronamespace
   WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
     AND f.prosrc ~* 'insert\s+into\s+("?public"?\s*\.\s*)?"?profiles"?(\s|\(|$)'
),
cuentas AS (
  SELECT count(*) AS total,
         count(*) FILTER (WHERE p.id IS NULL) AS sin_perfil,
         count(*) FILTER (WHERE p.id IS NULL AND EXISTS (
           SELECT 1 FROM auth.sessions s WHERE s.user_id = u.id)) AS sin_perfil_con_sesion,
         count(*) FILTER (WHERE p.id IS NULL AND EXISTS (
           SELECT 1 FROM auth.refresh_tokens rt
            WHERE rt.user_id::text = u.id::text AND NOT coalesce(rt.revoked, false))) AS sin_perfil_con_token,
         count(*) FILTER (WHERE p.id IS NULL AND u.banned_until > now()) AS sin_perfil_bloqueadas,
         count(*) FILTER (WHERE p.id IS NULL AND u.deleted_at IS NOT NULL) AS sin_perfil_borradas
    FROM auth.users u
    LEFT JOIN public.profiles p ON p.id = u.id
),
-- Senales, no pruebas, de un perfil que no creo el alta: el alta pone el
-- correo de la cuenta, created_at de ese momento, un user_id U y 7 digitos y
-- ese mismo codigo como username; el RPC de username rechaza los reservados,
-- y desde 20261011120000 nadie se vuelve vendedor sin confirmar la visibilidad.
senales AS (
  SELECT count(*) AS perfiles,
         count(*) FILTER (WHERE u.id IS NULL) AS sin_cuenta,
         count(*) FILTER (WHERE p.created_at < u.created_at - interval '1 minute') AS antes_que_su_cuenta,
         count(*) FILTER (WHERE p.user_id IS NULL OR p.user_id !~ '^U[0-9]{7}$') AS user_id_raro,
         count(*) FILTER (WHERE lower(btrim(p.username)) = ANY (ARRAY[
           'admin', 'administrador', 'administrator', 'moderador', 'moderator',
           'vicino', 'vicinomarket', 'soporte', 'support', 'ayuda', 'help',
           'root', 'sistema', 'system', 'api', 'www', 'oficial', 'official',
           'null', 'undefined', 'anonimo', 'anonymous'])) AS username_reservado,
         count(*) FILTER (WHERE u.id IS NOT NULL
                            AND lower(coalesce(p.email, '')) <> lower(coalesce(u.email, ''))) AS correo_distinto,
         count(*) FILTER (WHERE p.es_vendedor IS TRUE AND p.seller_visibility_confirmed_at IS NULL
                            AND p.created_at >= timestamptz '2026-10-11 00:00:00-06') AS vendedor_sin_confirmar
    FROM public.profiles p
    LEFT JOIN auth.users u ON u.id = p.id
)
SELECT n, comprobacion, resultado
  FROM (
    SELECT 1 AS n, 'corre como' AS comprobacion,
           q.rol || CASE WHEN q.ve_todo THEN ' (ve todas las filas de profiles)'
                         ELSE ' (NO ve todas las filas: la RLS recorta los conteos)' END AS resultado
      FROM quien q
    UNION ALL
    SELECT 2, 'migracion 20261206235517 (el cliente no crea perfiles) aplicada',
           CASE WHEN EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations
                              WHERE version = '20261206235517') THEN 'si' ELSE 'no' END
    UNION ALL
    SELECT 3, 'profiles: dueno / RLS activa / RLS forzada',
           t.dueno || ' / ' || CASE WHEN t.relrowsecurity THEN 'si' ELSE 'NO' END
             || ' / ' || CASE WHEN t.relforcerowsecurity THEN 'SI' ELSE 'no' END
      FROM tabla t
    UNION ALL
    SELECT 4, 'authenticated: INSERT de tabla / columnas con INSERT',
           CASE WHEN p.auth_tabla THEN 'SI' ELSE 'no' END || ' / ' || p.auth_n
      FROM privilegios p
    UNION ALL
    SELECT 5, 'authenticated puede INSERT en (columnas)', coalesce(p.auth_columnas, '(ninguna)')
      FROM privilegios p
    UNION ALL
    SELECT 6, 'authenticated puede crear filas de profiles (efectivo: tabla, columnas, herencia y PUBLIC)',
           CASE WHEN p.auth_efectivo THEN 'SI' ELSE 'no' END
      FROM privilegios p
    UNION ALL
    SELECT 7, 'anon / PUBLIC: INSERT en profiles',
           CASE WHEN p.anon_efectivo THEN 'SI' ELSE 'no' END || ' / '
             || CASE WHEN x.inserta THEN 'SI' ELSE 'no' END
      FROM privilegios p, publico x
    UNION ALL
    SELECT 8, 'quien concedio los INSERT de columna de authenticated', coalesce(c.lista, '(nadie)')
      FROM concedentes c
    UNION ALL
    SELECT 9, 'service_role: INSERT de tabla (semillas)',
           CASE WHEN p.service_tabla THEN 'si' ELSE 'NO' END
      FROM privilegios p
    UNION ALL
    SELECT 10, 'politica «Allow trigger insert profiles»: comando / roles / tipo / igual a la del repo',
           coalesce((SELECT pi.resumen FROM politica_insert pi), '(no existe)')
    UNION ALL
    SELECT 11, 'politicas de profiles que aplican a INSERT (INSERT o ALL)',
           coalesce((SELECT string_agg(p.nombre, ', ' ORDER BY p.nombre COLLATE "C")
                       FROM politicas p WHERE p.polcmd IN ('a', '*')), '(ninguna)')
    UNION ALL
    SELECT 12, 'todas las politicas de profiles (comando)',
           coalesce((SELECT string_agg(p.nombre || ' (' || p.comando || ')', ', ' ORDER BY p.nombre COLLATE "C")
                       FROM politicas p), '(ninguna)')
    UNION ALL
    SELECT 13, 'triggers de profiles que disparan en INSERT',
           coalesce((SELECT string_agg(d.nombre || CASE WHEN (d.tipo & 2) <> 0 THEN ' (BEFORE)' ELSE ' (AFTER)' END
                                       || CASE WHEN d.tgenabled = 'D' THEN ' (desactivado)' ELSE '' END,
                                       ', ' ORDER BY d.nombre COLLATE "C")
                       FROM disparadores d WHERE (d.tipo & 4) <> 0), '(ninguno)')
    UNION ALL
    SELECT 14, 'triggers de profiles que solo disparan en UPDATE',
           coalesce((SELECT string_agg(d.nombre, ', ' ORDER BY d.nombre COLLATE "C")
                       FROM disparadores d WHERE (d.tipo & 4) = 0 AND (d.tipo & 16) <> 0), '(ninguno)')
    UNION ALL
    SELECT 15, 'handle_new_user: version del cuerpo / SECURITY DEFINER / dueno / su dueno inserta y salta la RLS',
           coalesce((SELECT CASE a.huella
                              WHEN '28a174dc4196d2e31ffd410b821dec1b' THEN '20261206221000'
                              WHEN '6a7e518775b74a6e07a7b46dd6dd247b' THEN '20260714000001'
                              WHEN 'c2d5f44c1ae9e81d68d792cc5891f98d' THEN '20260327000002 (se traga los errores)'
                              WHEN 'cb52dcad99408530c195ff37f3e0d5a6' THEN '20260320000002'
                              ELSE 'otra (md5 ' || a.huella || ')'
                            END
                            || ' / ' || CASE WHEN a.prosecdef THEN 'si' ELSE 'NO' END
                            || ' / ' || a.dueno
                            || ' / ' || CASE WHEN a.salta_rls THEN 'si' ELSE 'NO' END
                       FROM alta a), '(no existe)')
    UNION ALL
    SELECT 16, 'funciones que insertan en profiles', coalesce(i.lista, '(ninguna)')
      FROM inserta_en_profiles i
    UNION ALL
    SELECT 17, 'contexto: cuentas en auth.users / perfiles / perfiles sin cuenta',
           c.total || ' / ' || s.perfiles || ' / ' || s.sin_cuenta
      FROM cuentas c, senales s
    UNION ALL
    SELECT 18, 'contexto: cuentas sin perfil / con sesion / con refresh token sin revocar / bloqueadas / con deleted_at',
           c.sin_perfil || ' / ' || c.sin_perfil_con_sesion || ' / ' || c.sin_perfil_con_token
             || ' / ' || c.sin_perfil_bloqueadas || ' / ' || c.sin_perfil_borradas
      FROM cuentas c
    UNION ALL
    SELECT 19, 'contexto: perfiles creados mas de 1 minuto antes que su cuenta', s.antes_que_su_cuenta::text
      FROM senales s
    UNION ALL
    SELECT 20, 'contexto: perfiles con user_id fuera del formato del alta (U y 7 digitos)', s.user_id_raro::text
      FROM senales s
    UNION ALL
    SELECT 21, 'contexto: perfiles con un username reservado', s.username_reservado::text
      FROM senales s
    UNION ALL
    SELECT 22, 'contexto: perfiles con un correo distinto del de su cuenta', s.correo_distinto::text
      FROM senales s
    UNION ALL
    SELECT 23, 'contexto: vendedores creados desde el 11-oct sin confirmar la visibilidad', s.vendedor_sin_confirmar::text
      FROM senales s
    UNION ALL
    SELECT 24, 'contexto: otros privilegios de tabla de authenticated sobre profiles', coalesce(o.lista, '(ninguno)')
      FROM otros o
    UNION ALL
    SELECT 25, 'vistas y reglas por las que anon o authenticated escriben en profiles con los permisos de su dueno',
           coalesce(p.lista, '(ninguno)')
      FROM por_otro p
  ) filas
 ORDER BY n;
