-- Solo el alta crea la fila de profiles: el cliente ya no puede insertarla.
--
-- Por que: authenticated tenia INSERT en 23 columnas de profiles
-- (20260826171000 y 20260826250000), entre ellas id, email, user_id, username,
-- es_vendedor, has_seen_onboarding y created_at, y la politica
-- "Allow trigger insert profiles" solo pide auth.uid() = id. Una cuenta que se
-- queda sin su fila (un borrado de cuenta a medias, un alta vieja que se
-- tragaba sus errores) podia crearla por PostgREST con los valores que
-- quisiera: el correo de otra persona, un user_id o un @ elegidos (tambien uno
-- reservado), una tienda sin confirmar terminos ni visibilidad
-- (guard_seller_confirmation solo mira UPDATE) o una antiguedad inventada. Un
-- tope de largo no lo arregla: el problema es que la persona elige esos
-- valores.
--
-- Nadie del lado del cliente lo necesita. La fila la crea handle_new_user,
-- trigger de auth.users, SECURITY DEFINER y de postgres, que es el dueno de
-- profiles: no usa los grants de authenticated y no pasa por la RLS, asi que
-- la politica de INSERT no le sirve de nada (es TO authenticated y el alta
-- corre como postgres). Ningun codigo de apps/, packages/ ni supabase/functions
-- inserta ni hace upsert en profiles con la sesion de una persona; las
-- semillas de apps/web usan service_role, que no cambia.
--
-- Que hace: le quita a PUBLIC, anon y authenticated el INSERT de profiles (el
-- de tabla y, con el, el de cada columna) y borra la politica de INSERT. No
-- toca SELECT, UPDATE ni DELETE, ni las otras politicas, ni handle_new_user,
-- ni service_role, ni ninguna fila.
--
-- Antes de terminar comprueba, y si algo falla aborta sin dejar nada a medias:
--   1. que anon y authenticated ya no tienen INSERT en ninguna columna de
--      profiles, ni heredado de otro rol ni concedido por alguien que no sea
--      el dueno de la tabla (quitarlo aqui solo alcanza a lo que concedio el);
--   2. que no queda ninguna politica permisiva de INSERT (o ALL) que aplique a
--      anon o a authenticated;
--   3. que el alta sigue pudiendo crear la fila sin la politica:
--      handle_new_user existe, es SECURITY DEFINER y su dueno tiene INSERT en
--      profiles y se salta la RLS;
--   4. que no hay otra puerta con los permisos de otro: ni una vista sin
--      security_invoker sobre profiles (directa o a traves de otra vista) en
--      la que anon o authenticated puedan insertar, ni una regla de otra tabla
--      que escriba en profiles y que anon o authenticated puedan disparar,
--      tengan para ello un privilegio de tabla o solo de alguna columna.
--      Las dos comprueban profiles con los privilegios y la RLS de su dueno,
--      no con los de quien escribe en ellas.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica.
-- Revision de solo lectura, antes y despues: scripts/sql/revisar-quien-crea-perfiles.sql
-- Reversion: docs/rollback/20261206235517_el_cliente_no_crea_perfiles_rollback.sql
-- Idempotente.

SET LOCAL lock_timeout = '5s';

DROP POLICY IF EXISTS "Allow trigger insert profiles" ON public.profiles;

REVOKE INSERT ON public.profiles FROM PUBLIC, anon, authenticated;

DO $verify$
DECLARE
  v_rol text;
  v_politicas text;
  v_alta regprocedure := to_regprocedure('public.handle_new_user()');
  v_definer boolean;
  v_dueno oid;
  v_puede boolean;
  v_puertas text;
BEGIN
  -- 1. has_any_column_privilege ve el INSERT de tabla, el de cada columna, el
  --    de PUBLIC y el heredado de otro rol.
  FOREACH v_rol IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF has_any_column_privilege(v_rol, 'public.profiles', 'INSERT') THEN
      RAISE EXCEPTION '% todavia puede insertar en public.profiles (heredado de otro rol o concedido por alguien que no es el dueno de la tabla); quitalo y vuelve a aplicar', v_rol;
    END IF;
  END LOOP;

  -- 2. Una politica aplica a un rol si es TO public o TO un rol del que tiene
  --    los privilegios (pg_has_role USAGE, como la RLS).
  SELECT string_agg(quote_ident(p.polname), ', ' ORDER BY p.polname)
    INTO v_politicas
    FROM pg_policy p
   WHERE p.polrelid = 'public.profiles'::regclass
     AND p.polcmd IN ('a', '*')
     AND p.polpermissive
     AND EXISTS (SELECT 1
                   FROM unnest(p.polroles) AS r (rol)
                  WHERE r.rol = 0
                     OR pg_has_role('anon', r.rol, 'USAGE')
                     OR pg_has_role('authenticated', r.rol, 'USAGE'));
  IF v_politicas IS NOT NULL THEN
    RAISE EXCEPTION 'queda una politica que deja insertar en public.profiles a anon o authenticated: %', v_politicas;
  END IF;

  -- 3. El dueno de una tabla se salta su RLS salvo que este forzada; un
  --    superusuario o un rol con BYPASSRLS, siempre.
  IF v_alta IS NULL THEN
    RAISE EXCEPTION 'no existe public.handle_new_user(): sin ella nadie crearia perfiles';
  END IF;
  SELECT f.prosecdef, f.proowner INTO v_definer, v_dueno
    FROM pg_proc f
   WHERE f.oid = v_alta;
  SELECT has_table_privilege(v_dueno, 'public.profiles', 'INSERT')
         AND (NOT c.relrowsecurity OR a.rolsuper OR a.rolbypassrls
              OR (pg_has_role(v_dueno, c.relowner, 'USAGE') AND NOT c.relforcerowsecurity))
    INTO v_puede
    FROM pg_class c, pg_roles a
   WHERE c.oid = 'public.profiles'::regclass AND a.oid = v_dueno;
  IF NOT v_definer THEN
    RAISE EXCEPTION 'public.handle_new_user() no es SECURITY DEFINER: sin la politica, el alta no podria crear perfiles';
  END IF;
  IF NOT coalesce(v_puede, false) THEN
    RAISE EXCEPTION 'el dueno de public.handle_new_user() (%) no puede insertar en public.profiles saltandose la RLS: sin la politica, el alta no podria crear perfiles', v_dueno::regrole;
  END IF;

  -- 4. Las vistas que leen profiles, directa o indirectamente: su regla
  --    _RETURN depende de profiles o de otra de ellas. Cuenta tambien la que
  --    solo la lee en una subconsulta: mejor negarse de mas que dejar una
  --    puerta. pg_relation_is_updatable: 8 es INSERT. El privilegio del
  --    cliente cuenta sea de tabla o de alguna columna (como en
  --    products_services): has_any_column_privilege ve los dos. DELETE solo
  --    existe de tabla, y has_any_column_privilege lo rechaza.
  WITH RECURSIVE sobre (oid) AS (
    SELECT 'public.profiles'::regclass::oid
    UNION
    SELECT r.ev_class
      FROM sobre s
      JOIN pg_depend d
        ON d.refclassid = 'pg_class'::regclass AND d.refobjid = s.oid
       AND d.classid = 'pg_rewrite'::regclass
      JOIN pg_rewrite r ON r.oid = d.objid AND r.ev_type = '1'
  )
  SELECT string_agg(x.puerta, ', ' ORDER BY x.puerta)
    INTO v_puertas
    FROM (
      SELECT 'vista ' || n.nspname || '.' || c.relname AS puerta
        FROM sobre s
        JOIN pg_class c ON c.oid = s.oid AND c.relkind = 'v'
        JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE (pg_relation_is_updatable(c.oid, false) & 8) = 8
         AND NOT coalesce((SELECT o.option_value::boolean
                             FROM pg_options_to_table(c.reloptions) o
                            WHERE o.option_name = 'security_invoker'), false)
         AND (has_any_column_privilege('anon', c.oid, 'INSERT')
              OR has_any_column_privilege('authenticated', c.oid, 'INSERT'))
      UNION ALL
      SELECT 'regla ' || r.rulename || ' en ' || n.nspname || '.' || c.relname
        FROM pg_rewrite r
        JOIN (VALUES ('2', 'UPDATE'), ('3', 'INSERT'), ('4', 'DELETE')) AS e (tipo, op)
          ON e.tipo = r.ev_type::text
        JOIN pg_class c ON c.oid = r.ev_class
        JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE r.ev_class <> 'public.profiles'::regclass
         AND EXISTS (SELECT 1 FROM pg_depend d
                      WHERE d.classid = 'pg_rewrite'::regclass AND d.objid = r.oid
                        AND d.refclassid = 'pg_class'::regclass
                        AND d.refobjid = 'public.profiles'::regclass)
         AND CASE e.op
               WHEN 'DELETE' THEN has_table_privilege('anon', c.oid, 'DELETE')
                                  OR has_table_privilege('authenticated', c.oid, 'DELETE')
               ELSE has_any_column_privilege('anon', c.oid, e.op)
                    OR has_any_column_privilege('authenticated', c.oid, e.op)
             END
    ) x;
  IF v_puertas IS NOT NULL THEN
    RAISE EXCEPTION 'anon o authenticated todavia pueden escribir en public.profiles con los permisos de otro por: %', v_puertas;
  END IF;
END
$verify$;

-- ---------------------------------------------------------------------------
-- Prueba de humo a mano (SQL Editor, como postgres; no deja nada). Como pide
-- CLAUDE.md, con SET LOCAL ROLE: el SQL Editor corre como postgres, que se
-- salta la RLS y tiene todos los privilegios.
--
--   BEGIN;
--   SET LOCAL ROLE authenticated;
--   SET LOCAL request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000000003","role":"authenticated"}';
--   INSERT INTO public.profiles (id, email)
--     VALUES ('00000000-0000-4000-8000-000000000003', 'x@example.test');
--   -- Esperado: ERROR 42501 permission denied for table profiles
--   ROLLBACK;
-- ---------------------------------------------------------------------------
