// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261206004100_el_cliente_no_escribe_disputas (hallazgo C7):
// antes, cualquier sesion insertaba en disputes una disputa ajena y ya
// «resuelta»; despues nadie del cliente escribe en la tabla, los participantes
// y el admin siguen leyendo y el admin resuelve por resolve_dispute_admin.
//
// La tabla, sus politicas vigentes y el RPC salen de las migraciones que los
// crearon, no de una copia. Todo es propiedad de `dueno`, un rol sin
// superusuario ni BYPASSRLS (el caso mas estricto): asi se prueba que el RPC
// sigue escribiendo solo por ser dueno de la tabla. El ensayo de staging
// (scripts/staging/ensayar-disputas-sin-insert.sql) tambien corre aqui.
//
//   pnpm exec tsx scripts/test-disputas-sin-insert.ts
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const root = fileURLToPath(new URL("../", import.meta.url));
const leer = (archivo: string) => readFile(path.join(root, archivo), "utf8");

const MIGRACION = "supabase/migrations/20261206004100_el_cliente_no_escribe_disputas.sql";
const REVERSION = "docs/rollback/20261206004100_el_cliente_no_escribe_disputas_rollback.sql";
const ENSAYO = "scripts/staging/ensayar-disputas-sin-insert.sql";
const TABLA = "supabase/migrations/20260320000013_disputes.sql";
const POLITICAS = "supabase/migrations/20260602000001_optimize_rls_performance.sql";
const RPC = "supabase/migrations/20260521000001_resolve_dispute_admin_rpc.sql";
const FIRMA_RPC = "public.resolve_dispute_admin(uuid, public.dispute_status, text)";

const comprador = "00000000-0000-4000-8000-000000000001";
const vendedor = "00000000-0000-4000-8000-000000000002";
const tercero = "00000000-0000-4000-8000-000000000003";
const admin = "00000000-0000-4000-8000-000000000004";
const otro = "00000000-0000-4000-8000-000000000005";
const venta = "10000000-0000-4000-8000-000000000001";

let checks = 0;
async function check(nombre: string, fn: () => Promise<void>) {
  await fn();
  checks++;
  console.log(`PASS ${nombre}`);
}

type ErrorPg = { code?: string; message?: string };
const rechazo = (codigo: string, texto: RegExp) => (error: ErrorPg) =>
  error.code === codigo && texto.test(error.message ?? "");
const SIN_PRIVILEGIO = rechazo("42501", /permission denied for table disputes/);

const BASE = `
  CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
  CREATE ROLE dueno NOSUPERUSER NOBYPASSRLS;
  GRANT anon, authenticated, service_role TO dueno;
  GRANT USAGE, CREATE ON SCHEMA public TO dueno;
  GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
  CREATE SCHEMA auth;
  GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role, dueno;
  CREATE TABLE auth.users (id uuid PRIMARY KEY);
  GRANT SELECT, REFERENCES ON auth.users TO dueno;
  -- Como la de Supabase: lee el sub de request.jwt.claim.sub o de request.jwt.claims.
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
    SELECT coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
                    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid
  $$;

  SET ROLE dueno;
  -- Los privilegios que Supabase da por defecto a lo que se crea en public.
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;
  -- Menos TRUNCATE, que 20260826360000_truncate_no_es_para_anon les quito en todo public.
  ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE TRUNCATE ON TABLES FROM anon, authenticated;
  CREATE TYPE public.app_role AS ENUM ('admin', 'moderator', 'user');
  CREATE TYPE public.dispute_status AS ENUM ('open', 'under_review', 'resolved_buyer', 'resolved_seller', 'closed');
  CREATE TABLE public.profiles (id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE, email text NOT NULL);
  CREATE TABLE public.user_roles (
    user_id uuid NOT NULL REFERENCES auth.users(id),
    role public.app_role NOT NULL,
    UNIQUE (user_id, role)
  );
  ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;
  CREATE POLICY "Users can view own roles" ON public.user_roles
    FOR SELECT TO authenticated USING ((select auth.uid()) = user_id);
  CREATE TABLE public.sale_confirmations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    buyer_id uuid NOT NULL REFERENCES public.profiles(id),
    seller_id uuid NOT NULL REFERENCES public.profiles(id),
    created_at timestamptz DEFAULT now()
  );
  CREATE TABLE public.audit_log (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    created_at timestamptz NOT NULL DEFAULT now(),
    actor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
    action text NOT NULL, target_type text, target_id text, metadata jsonb DEFAULT '{}'::jsonb
  );
  ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY;
  CREATE FUNCTION public.handle_updated_at() RETURNS trigger LANGUAGE plpgsql
    AS $$ BEGIN NEW.updated_at = now(); RETURN NEW; END $$;
  -- has_role como esta en produccion (ver scripts/test-roles-sin-atajos.ts).
  CREATE FUNCTION public.has_role(_user_id uuid, _role app_role)
   RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER
   SET search_path TO 'public', 'pg_temp'
  AS $function$
  BEGIN
    IF _user_id IS DISTINCT FROM (SELECT auth.uid())
       AND NOT EXISTS (SELECT 1 FROM user_roles
                        WHERE user_id = (SELECT auth.uid()) AND role = 'admin'::app_role) THEN
      RETURN false;
    END IF;
    RETURN EXISTS (SELECT 1 FROM user_roles WHERE user_id = _user_id AND role = _role);
  END;
  $function$;
`;

const DATOS = `
  INSERT INTO auth.users VALUES ('${comprador}'), ('${vendedor}'), ('${tercero}'), ('${admin}'), ('${otro}');
  INSERT INTO public.profiles VALUES ('${comprador}', 'c@ejemplo.mx'), ('${vendedor}', 'v@ejemplo.mx'),
    ('${tercero}', 't@ejemplo.mx'), ('${admin}', 'a@ejemplo.mx'), ('${otro}', 'o@ejemplo.mx');
  INSERT INTO public.sale_confirmations (id, buyer_id, seller_id) VALUES ('${venta}', '${comprador}', '${vendedor}');
`;

/** disputes, sus politicas y el RPC tal como los dejaron las migraciones del repo. */
async function baseComoHoy(): Promise<PGlite> {
  const politicas = (await leer(POLITICAS)).match(
    /ALTER POLICY "Participants can view own disputes"[\s\S]*?ALTER POLICY "Admin can manage disputes"[\s\S]*?\);/,
  );
  assert.ok(politicas, "20260602000001 trae las tres politicas de disputes");
  const db = new PGlite();
  await db.exec(BASE);
  await db.exec(await leer(TABLA));
  await db.exec(politicas[0]);
  await db.exec(await leer(RPC));
  // El ACL de 20260827100000.
  await db.exec(`REVOKE EXECUTE ON FUNCTION ${FIRMA_RPC} FROM PUBLIC, anon;
    GRANT EXECUTE ON FUNCTION ${FIRMA_RPC} TO authenticated, service_role;`);
  await db.exec("RESET ROLE");
  await db.exec(DATOS);
  return db;
}

async function main() {
  const migracion = await leer(MIGRACION);
  const verificacion = migracion.match(/DO \$verify\$[\s\S]*?\$verify\$;/);
  assert.ok(verificacion, "la migracion trae su bloque de verificacion");

  /** Como lo haria PostgREST: rol y claims de la sesion. */
  const como = async <T>(db: PGlite, sub: string | null, rol: "authenticated" | "anon", fn: () => Promise<T>) => {
    await db.query("SELECT set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub, role: rol })]);
    await db.exec(`SET ROLE ${rol}`);
    try {
      return await fn();
    } finally {
      await db.exec("RESET ROLE");
      await db.query("SELECT set_config('request.jwt.claims', '', false)");
    }
  };
  /** Como corre una migracion en Supabase: con el dueno de las tablas, que no es superusuario. */
  const comoDueno = async (db: PGlite, sql: string) => {
    const { rows } = await db.query<{ su: string; superusuario: boolean }>(
      "SELECT session_user AS su, (SELECT rolsuper FROM pg_roles WHERE rolname = session_user) AS superusuario",
    );
    const sesion = rows[0];
    assert.ok(sesion?.superusuario, "comoDueno tiene que empezar desde el superusuario");
    await db.exec("SET SESSION AUTHORIZATION dueno");
    try {
      await db.exec(sql);
    } catch (error) {
      // Un BEGIN explicito que fallo deja la transaccion abierta y abortada.
      await db.exec("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      // En PGlite, RESET SESSION AUTHORIZATION se queda en dueno: hay que nombrar al superusuario.
      await db.exec(`SET SESSION AUTHORIZATION "${sesion.su}"`);
    }
  };
  const insertarComo = (db: PGlite, sub: string, motivo: string, status = "open") =>
    como(db, sub, "authenticated", () =>
      db.query(
        `INSERT INTO public.disputes (sale_confirmation_id, reporter_id, reported_id, motivo, status)
         VALUES ($1, $2, $3, $4, $5::public.dispute_status)`,
        [venta, sub, vendedor, motivo, status],
      ));
  const politicas = async (db: PGlite) =>
    (await db.query<{ p: string }>(
      `SELECT policyname || ':' || cmd AS p FROM pg_policies WHERE tablename = 'disputes'
        ORDER BY (policyname || ':' || cmd) COLLATE "C"`,
    )).rows.map((fila) => fila.p);
  const puede = async (db: PGlite, rol: string, privilegio: string) =>
    (await db.query<{ ok: boolean }>(
      "SELECT has_any_column_privilege($1::name, 'public.disputes', $2::text) AS ok", [rol, privilegio],
    )).rows[0]?.ok === true;
  /** Todo el ACL de disputes, de tabla y por columna: a quien, que, y quien lo concedio. */
  const privilegios = async (db: PGlite) =>
    (await db.query<{ p: string }>(
      `SELECT p FROM (
         SELECT format('%s:%s:%s', CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END,
                       a.privilege_type, a.grantor::regrole::text) AS p
           FROM pg_class c, aclexplode(c.relacl) a
          WHERE c.oid = 'public.disputes'::regclass
         UNION ALL
         SELECT format('%s:%s(%s):%s', CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END,
                       a.privilege_type, att.attname, a.grantor::regrole::text)
           FROM pg_attribute att, aclexplode(att.attacl) a
          WHERE att.attrelid = 'public.disputes'::regclass
       ) acl ORDER BY p COLLATE "C"`,
    )).rows.map((fila) => fila.p);
  const cuantasFilas = async (db: PGlite) =>
    (await db.query<{ disputas: number; bitacora: number; roles: number }>(
      `SELECT (SELECT count(*) FROM public.disputes)::int AS disputas,
              (SELECT count(*) FROM public.audit_log)::int AS bitacora,
              (SELECT count(*) FROM public.user_roles)::int AS roles`,
    )).rows[0];
  const POLITICAS_DE_HOY = [
    "Admin can manage disputes:ALL",
    "Participants can view own disputes:SELECT",
    "Users can create disputes:INSERT",
  ];
  const POLITICAS_NUEVAS = ["Participants can view own disputes:SELECT", "disputes_admin_lectura:SELECT"];

  await check("el ensayo de staging trae el cuerpo exacto de la migracion", async () => {
    const inicio = migracion.indexOf("SET LOCAL lock_timeout = '5s';");
    const fin = migracion.indexOf("$verify$;", inicio) + "$verify$;".length;
    assert.ok(inicio >= 0 && fin > inicio, "la migracion tiene cuerpo");
    assert.ok((await leer(ENSAYO)).includes(migracion.slice(inicio, fin)), "el ensayo se desfaso de la migracion");
  });

  const ensayo = await baseComoHoy();
  try {
    await check("el ensayo de staging pasa completo, salta a los admins y no deja nada escrito", async () => {
      // El primer perfil ajeno a la venta ya es admin, como puede pasar en el
      // staging: si el ensayo lo tomara de «tercero», fallaria sin haber hueco.
      await ensayo.exec(`INSERT INTO public.user_roles VALUES ('${tercero}', 'admin')`);
      const antes = { filas: await cuantasFilas(ensayo), privilegios: await privilegios(ensayo) };
      await comoDueno(ensayo, await leer(ENSAYO));
      assert.deepEqual(await politicas(ensayo), POLITICAS_DE_HOY, "la migracion quedo deshecha");
      assert.deepEqual(await privilegios(ensayo), antes.privilegios, "los privilegios quedaron como estaban");
      assert.deepEqual(await cuantasFilas(ensayo), antes.filas, "sin disputas, bitacora ni roles de prueba");
    });
  } finally {
    await ensayo.close();
  }

  const db = await baseComoHoy();
  try {
    await db.exec(`INSERT INTO public.user_roles VALUES ('${admin}', 'admin')`);
    const privilegiosDeHoy = await privilegios(db);
    assert.ok(!privilegiosDeHoy.some((p) => /^(anon|authenticated):TRUNCATE:/.test(p)),
      "la base de prueba tiene que nacer sin TRUNCATE para anon y authenticated, como produccion");

    await check("hoy un tercero inserta una disputa ajena ya resuelta (el hueco C7)", async () => {
      await insertarComo(db, tercero, "tercero", "resolved_buyer");
      const { rows } = await db.query<{ status: string }>("SELECT status::text FROM public.disputes");
      assert.deepEqual(rows, [{ status: "resolved_buyer" }]);
      await db.exec("DELETE FROM public.disputes WHERE motivo = 'tercero'");
    });

    await comoDueno(db, migracion);

    await check("anon y authenticated ya no escriben en disputes, ni por tabla ni por columna", async () => {
      for (const rol of ["anon", "authenticated"]) {
        for (const privilegio of ["INSERT", "UPDATE", "REFERENCES"]) {
          assert.equal(await puede(db, rol, privilegio), false, `${rol} ${privilegio}`);
        }
      }
      assert.equal(await puede(db, "authenticated", "SELECT"), true, "el SELECT se conserva");
      assert.deepEqual(await politicas(db), POLITICAS_NUEVAS);
    });

    await check("tercero, anon, participantes y admin reciben 42501 por privilegio al escribir directo", async () => {
      await assert.rejects(() => insertarComo(db, tercero, "tercero", "resolved_buyer"), SIN_PRIVILEGIO);
      await assert.rejects(() => insertarComo(db, comprador, "comprador"), SIN_PRIVILEGIO);
      await assert.rejects(() => insertarComo(db, admin, "admin"), SIN_PRIVILEGIO);
      await assert.rejects(
        () => como(db, null, "anon", () => db.query(
          `INSERT INTO public.disputes (sale_confirmation_id, reporter_id, reported_id, motivo)
           VALUES ($1, $2, $3, 'anon')`, [venta, tercero, vendedor])),
        SIN_PRIVILEGIO,
      );
      await db.exec(`INSERT INTO public.disputes (sale_confirmation_id, reporter_id, reported_id, motivo)
        VALUES ('${venta}', '${comprador}', '${vendedor}', 'abierta')`);
      await assert.rejects(
        () => como(db, admin, "authenticated", () => db.query("UPDATE public.disputes SET status = 'closed'")),
        SIN_PRIVILEGIO,
      );
      await assert.rejects(
        () => como(db, vendedor, "authenticated", () => db.query("DELETE FROM public.disputes")),
        SIN_PRIVILEGIO,
      );
    });

    await check("participantes y admin leen; el admin resuelve por RPC y queda en audit_log", async () => {
      const cuantas = (sub: string) =>
        como(db, sub, "authenticated", async () =>
          Number((await db.query<{ n: number }>("SELECT count(*) AS n FROM public.disputes")).rows[0]?.n));
      assert.equal(await cuantas(comprador), 1);
      assert.equal(await cuantas(vendedor), 1);
      assert.equal(await cuantas(admin), 1);
      assert.equal(await cuantas(tercero), 0);
      const { rows } = await db.query<{ id: string }>("SELECT id FROM public.disputes");
      const id = rows[0]?.id;
      await como(db, admin, "authenticated", () =>
        db.query(`SELECT ${FIRMA_RPC.replace(/\(.*$/, "")}($1, 'closed', 'nota')`, [id]));
      const { rows: hecho } = await db.query<{ status: string; admin_id: string; bitacora: number }>(
        `SELECT d.status::text, d.admin_id::text,
                (SELECT count(*) FROM public.audit_log WHERE target_id = d.id::text AND action = 'resolve_dispute')::int AS bitacora
           FROM public.disputes d WHERE d.id = $1`, [id]);
      assert.deepEqual(hecho, [{ status: "closed", admin_id: admin, bitacora: 1 }]);
    });

    await check("la migracion es reaplicable", async () => {
      await comoDueno(db, migracion);
      assert.deepEqual(await politicas(db), POLITICAS_NUEVAS);
    });

    await check("la verificacion detecta un INSERT devuelto por columna", async () => {
      await db.exec("GRANT INSERT (motivo) ON public.disputes TO authenticated");
      await assert.rejects(() => comoDueno(db, verificacion[0]), /authenticated conserva INSERT/);
      await db.exec("REVOKE INSERT (motivo) ON public.disputes FROM authenticated");
      await comoDueno(db, verificacion[0]);
    });

    await check("la verificacion detecta una politica de escritura con otro nombre", async () => {
      await db.exec(`CREATE POLICY otra_escritura ON public.disputes
        FOR INSERT TO authenticated WITH CHECK (true)`);
      await assert.rejects(() => comoDueno(db, verificacion[0]),
        /quedan politicas de escritura en disputes: otra_escritura \(INSERT\)/);
      await db.exec("DROP POLICY otra_escritura ON public.disputes");
      await comoDueno(db, verificacion[0]);
    });

    await check("la verificacion detecta un RPC cuyo dueno no se salta la RLS", async () => {
      await db.exec(`CREATE ROLE ajeno NOSUPERUSER NOBYPASSRLS;
        GRANT USAGE ON SCHEMA public TO ajeno; GRANT UPDATE ON public.disputes TO ajeno;
        ALTER FUNCTION ${FIRMA_RPC} OWNER TO ajeno;`);
      await assert.rejects(() => comoDueno(db, verificacion[0]), /ya no podria escribir disputes/);
      await db.exec(`ALTER FUNCTION ${FIRMA_RPC} OWNER TO dueno;
        REVOKE UPDATE ON public.disputes FROM ajeno;`);
      await comoDueno(db, verificacion[0]);
    });

    await check("la reversion deja exactamente las politicas y los privilegios de antes (y el hueco)", async () => {
      await comoDueno(db, await leer(REVERSION));
      assert.deepEqual(await politicas(db), POLITICAS_DE_HOY);
      assert.deepEqual(await privilegios(db), privilegiosDeHoy, "ni un privilegio de mas ni de menos (TRUNCATE no vuelve)");
      await insertarComo(db, tercero, "tercero otra vez", "resolved_buyer");
      await comoDueno(db, migracion);
      await assert.rejects(() => insertarComo(db, tercero, "tercero de nuevo"), SIN_PRIVILEGIO);
    });
  } finally {
    await db.close();
  }

  // Supabase: un privilegio concedido por otro grantor (p. ej. supabase_admin)
  // no lo quita el REVOKE de postgres. La migracion tiene que abortar entera.
  const otroGrantor = await baseComoHoy();
  try {
    await check("si otro grantor concedio el INSERT, la migracion aborta y no deja nada a medias", async () => {
      // GRANTED BY no acepta a otro rol en objetos: el grant lo hace el propio otro_grantor.
      await otroGrantor.exec(`CREATE ROLE otro_grantor NOSUPERUSER;
        GRANT USAGE ON SCHEMA public TO otro_grantor;
        GRANT INSERT ON public.disputes TO otro_grantor WITH GRANT OPTION;
        SET ROLE otro_grantor;
        GRANT INSERT ON public.disputes TO authenticated;
        RESET ROLE;`);
      assert.ok((await privilegios(otroGrantor)).includes("authenticated:INSERT:otro_grantor"));
      const antes = { politicas: await politicas(otroGrantor), privilegios: await privilegios(otroGrantor) };
      await assert.rejects(() => comoDueno(otroGrantor, migracion), /authenticated conserva INSERT/);
      assert.deepEqual(
        { politicas: await politicas(otroGrantor), privilegios: await privilegios(otroGrantor) },
        antes,
      );
    });
  } finally {
    await otroGrantor.close();
  }
  console.log(`PASS ${checks}/${checks} disputes: el cliente ya no las escribe; el admin las lee y resuelve por RPC.`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
