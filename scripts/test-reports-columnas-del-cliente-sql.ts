// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261221190500_reports_columnas_del_cliente: authenticated inserta
// en reports solo las columnas que manda POST /api/reports, y las demas las
// pone la base. Tambien compara ese permiso con el insert de la ruta: si la
// ruta gana una columna sin su GRANT, falla aqui y no en produccion.
//
// La tabla, sus politicas, los disparadores y sus funciones salen de las
// migraciones que los dejaron asi, no de una copia. Todo es propiedad de
// `dueno`, un rol sin superusuario ni BYPASSRLS, como el que aplica migraciones.
//
//   pnpm exec tsx scripts/test-reports-columnas-del-cliente-sql.ts
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const root = fileURLToPath(new URL("../", import.meta.url));
const leer = async (archivo: string) =>
  (await readFile(path.join(root, archivo), "utf8")).replaceAll("\r\n", "\n");

const VERSION = "20261221190500";
const MIGRACION = `supabase/migrations/${VERSION}_reports_columnas_del_cliente.sql`;
const REVERSION = `docs/rollback/${VERSION}_reports_columnas_del_cliente_rollback.sql`;
const RUTA = "apps/web/app/api/reports/route.ts";

const ana = "00000000-0000-4000-8000-000000000001";
const beto = "00000000-0000-4000-8000-000000000002";
const caro = "00000000-0000-4000-8000-000000000003";
const vendedor = "00000000-0000-4000-8000-000000000004";
const anuncioA = "10000000-0000-4000-8000-000000000001";
const anuncioB = "10000000-0000-4000-8000-000000000002";
const anuncioC = "10000000-0000-4000-8000-000000000003";

let checks = 0;
async function check(nombre: string, fn: () => Promise<void>) {
  await fn();
  checks++;
  console.log(`PASS ${nombre}`);
}

type ErrorPg = { code?: string; message?: string };
const rechazo = (codigo: string, texto: RegExp) => (error: ErrorPg) =>
  error.code === codigo && texto.test(error.message ?? "");
const SIN_PRIVILEGIO = rechazo("42501", /permission denied for table reports/);

/** Un trozo de una migracion, o falla diciendo cual se movio. */
async function trozo(archivo: string, patron: RegExp): Promise<string> {
  const encontrado = (await leer(archivo)).match(patron);
  assert.ok(encontrado, `${archivo} ya no trae ${patron}`);
  return encontrado[0];
}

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
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
    SELECT (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid
  $$;
  -- Vault y pg_net de mentira: el aviso se anota en una tabla en vez de salir.
  CREATE SCHEMA vault; CREATE SCHEMA net;
  GRANT USAGE ON SCHEMA vault, net TO dueno;
  CREATE TABLE vault.decrypted_secrets (name text, decrypted_secret text);
  INSERT INTO vault.decrypted_secrets VALUES ('webhook_secret', 'de-mentira');
  CREATE TABLE net.avisos (cuerpo jsonb);
  GRANT SELECT ON vault.decrypted_secrets TO dueno;
  GRANT INSERT ON net.avisos TO dueno;
  CREATE FUNCTION net.http_post(url text, headers jsonb, body jsonb, timeout_milliseconds integer)
    RETURNS bigint LANGUAGE sql AS $$ INSERT INTO net.avisos VALUES (body); SELECT 1::bigint $$;
  CREATE SCHEMA supabase_migrations;
  GRANT USAGE ON SCHEMA supabase_migrations TO dueno;
  CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY, name text);
  GRANT SELECT, INSERT, DELETE ON supabase_migrations.schema_migrations TO dueno;

  SET ROLE dueno;
  -- Los privilegios que Supabase da por defecto a lo que se crea en public,
  -- menos TRUNCATE (20260826360000).
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE TRUNCATE ON TABLES FROM anon, authenticated;
  CREATE TYPE public.app_role AS ENUM ('admin', 'moderator', 'user');
  CREATE TABLE public.user_roles (user_id uuid NOT NULL, role public.app_role NOT NULL, UNIQUE (user_id, role));
  CREATE FUNCTION public.has_role(_user_id uuid, _role public.app_role) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
      SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _user_id AND role = _role)
    $$;
  CREATE FUNCTION public.handle_updated_at() RETURNS trigger LANGUAGE plpgsql
    AS $$ BEGIN NEW.updated_at = now(); RETURN NEW; END $$;
  CREATE TABLE public.products_services (id uuid PRIMARY KEY, creador_id uuid NOT NULL, is_hidden boolean NOT NULL DEFAULT false);
  CREATE TABLE public.reviews (id uuid PRIMARY KEY, is_hidden boolean NOT NULL DEFAULT false);
  CREATE TABLE public.messages (id uuid PRIMARY KEY, is_hidden boolean NOT NULL DEFAULT false);
  CREATE TABLE public.community_posts (id uuid PRIMARY KEY, is_hidden boolean NOT NULL DEFAULT false);
`;

const DATOS = `
  INSERT INTO auth.users VALUES ('${ana}'), ('${beto}'), ('${caro}'), ('${vendedor}');
  INSERT INTO public.products_services (id, creador_id)
    VALUES ('${anuncioA}', '${vendedor}'), ('${anuncioB}', '${vendedor}'), ('${anuncioC}', '${vendedor}');
`;

/** reports con sus politicas, disparadores y funciones, tal como estan hoy. */
async function baseComoHoy(): Promise<PGlite> {
  const tabla = "supabase/migrations/20260429120000_moderation_reports.sql";
  const ocultado = "supabase/migrations/20260912220000_comunidades_moderacion.sql";
  const piezas = [
    await trozo(tabla, /CREATE TYPE report_target_type[\s\S]*?(?=\n-- 3\. Tabla user_blocks)/),
    await leer("supabase/migrations/20260912210000_comunidades_report_target.sql"),
    await trozo("supabase/migrations/20260429120001_moderation_rls.sql",
      /ALTER TABLE public\.reports ENABLE ROW LEVEL SECURITY;[\s\S]*?(?=\n-- 2\. RLS en user_blocks)/),
    await trozo("supabase/migrations/20260602000001_optimize_rls_performance.sql",
      /ALTER POLICY "users_can_create_reports"[\s\S]*?ALTER POLICY "admins_update_reports"[\s\S]*?WITH CHECK \([\s\S]*?\n {2}\);/),
    await leer("supabase/migrations/20260429120003_csam_critical_reports.sql"),
    await trozo(ocultado, /CREATE OR REPLACE FUNCTION public\.auto_hide_on_threshold\(\)[\s\S]*?\$function\$;/),
    await trozo(ocultado, /CREATE OR REPLACE FUNCTION public\.handle_child_safety_report\(\)[\s\S]*?\$function\$;/),
    await trozo(tabla, /CREATE TRIGGER trg_reports_auto_hide[\s\S]*?;/),
    await leer("supabase/migrations/20260826070000_report_notifier_prod_url_and_vault_secret.sql"),
  ];
  const db = new PGlite();
  await db.exec(BASE);
  for (const pieza of piezas) await db.exec(pieza);
  await db.exec("RESET ROLE");
  await db.exec(DATOS);
  return db;
}

/** Las columnas del insert de la ruta, leidas de su codigo. */
async function columnasDeLaRuta(): Promise<string[]> {
  const insert = (await leer(RUTA)).match(/\.from\("reports"\)\s*\.insert\(\{([\s\S]*?)\}\)/);
  assert.ok(insert?.[1], `${RUTA} ya no inserta en reports con .from("reports").insert({ ... })`);
  assert.doesNotMatch(insert[1], /\.\.\./, "el insert de la ruta usa un spread: esta prueba no puede leer sus columnas");
  return [...insert[1].matchAll(/^\s*([a-z_]+)\s*(?::|,|$)/gm)].map((m) => m[1] ?? "").sort();
}

async function main() {
  const migracion = await leer(MIGRACION);
  const reversion = await leer(REVERSION);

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
    const { rows } = await db.query<{ su: string }>("SELECT session_user AS su");
    await db.exec("SET SESSION AUTHORIZATION dueno");
    try {
      await db.exec(sql);
    } catch (error) {
      await db.exec("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      await db.exec(`SET SESSION AUTHORIZATION "${rows[0]?.su}"`);
    }
  };
  const aplicar = (db: PGlite) =>
    comoDueno(db, `BEGIN;\n${migracion}\nINSERT INTO supabase_migrations.schema_migrations
      VALUES ('${VERSION}', 'reports_columnas_del_cliente') ON CONFLICT DO NOTHING;\nCOMMIT;`);
  /** El mismo INSERT que arma PostgREST para la ruta: sus columnas y RETURNING id. */
  const reportar = (db: PGlite, quien: string, anuncio: string, motivo = "spam", sesion = quien) =>
    como(db, sesion, "authenticated", async () => {
      const { rows } = await db.query<{ id: string }>(
        `INSERT INTO public.reports (reporter_id, target_type, target_id, reason, description)
         VALUES ($1, 'listing', $2, $3::public.report_reason, $4) RETURNING id`,
        [quien, anuncio, motivo, "Descripcion de prueba"],
      );
      return rows[0]?.id ?? "";
    });
  const columnasQuePuedeInsertar = async (db: PGlite, rol: string) =>
    (await db.query<{ c: string }>(
      `SELECT attname::text AS c FROM pg_attribute
        WHERE attrelid = 'public.reports'::regclass AND attnum > 0 AND NOT attisdropped
          AND has_column_privilege($1::name, attrelid, attnum, 'INSERT')
        ORDER BY attname::text COLLATE "C"`, [rol],
    )).rows.map((fila) => fila.c);
  const todasLasColumnas = async (db: PGlite) =>
    (await db.query<{ c: string }>(
      `SELECT attname::text AS c FROM pg_attribute
        WHERE attrelid = 'public.reports'::regclass AND attnum > 0 AND NOT attisdropped ORDER BY attnum`,
    )).rows.map((fila) => fila.c);
  /** Todo el ACL de reports, de tabla y por columna. */
  const privilegios = async (db: PGlite) =>
    (await db.query<{ p: string }>(
      `SELECT p FROM (
         SELECT format('%s:%s', CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END, a.privilege_type) AS p
           FROM pg_class c, aclexplode(c.relacl) a WHERE c.oid = 'public.reports'::regclass
         UNION ALL
         SELECT format('%s:%s(%s)', CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END,
                       a.privilege_type, att.attname)
           FROM pg_attribute att, aclexplode(att.attacl) a WHERE att.attrelid = 'public.reports'::regclass
       ) acl ORDER BY p COLLATE "C"`,
    )).rows.map((fila) => fila.p);
  const cuantos = async (db: PGlite, tabla: string) =>
    (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${tabla}`)).rows[0]?.n;
  const oculto = async (db: PGlite, anuncio: string) =>
    (await db.query<{ o: boolean }>("SELECT is_hidden AS o FROM public.products_services WHERE id = $1", [anuncio])).rows[0]?.o;

  const delCliente = await columnasDeLaRuta();
  const db = await baseComoHoy();
  try {
    const antes = await privilegios(db);

    await check("la migracion se aplica como el dueno de la tabla y se puede repetir", async () => {
      await aplicar(db);
      const una = await privilegios(db);
      await aplicar(db);
      assert.deepEqual(await privilegios(db), una);
    });

    await check("authenticated inserta justo las columnas que manda /api/reports", async () => {
      assert.equal(delCliente.length, 5, `la ruta manda ${delCliente.join(", ")}`);
      assert.deepEqual(await columnasQuePuedeInsertar(db, "authenticated"), delCliente);
      assert.deepEqual(await columnasQuePuedeInsertar(db, "anon"), []);
      assert.deepEqual(await columnasQuePuedeInsertar(db, "service_role"), (await todasLasColumnas(db)).sort());
    });

    await check("los demas permisos de reports no cambian", async () => {
      const sinInsertDelCliente = (lista: string[]) =>
        lista.filter((p) => !/^(anon|authenticated):INSERT/.test(p));
      assert.deepEqual(sinInsertDelCliente(await privilegios(db)), sinInsertDelCliente(antes));
    });

    await check("un reporte normal entra, sale el aviso y la base pone lo demas", async () => {
      const avisos = await cuantos(db, "net.avisos");
      const id = await reportar(db, ana, anuncioA);
      const { rows } = await db.query<Record<string, unknown>>(
        `SELECT status, reviewed_by, reviewed_at, resolution_notes, description,
                created_at BETWEEN now() - interval '1 minute' AND now() + interval '1 minute' AS creado_ahora,
                updated_at BETWEEN now() - interval '1 minute' AND now() + interval '1 minute' AS actualizado_ahora
           FROM public.reports WHERE id = $1`, [id],
      );
      assert.deepEqual(rows, [{
        status: "pending", reviewed_by: null, reviewed_at: null, resolution_notes: null,
        description: "Descripcion de prueba", creado_ahora: true, actualizado_ahora: true,
      }]);
      assert.equal(await cuantos(db, "net.avisos"), (avisos ?? 0) + 1);
    });

    await check("repetir el reporte sigue dando 23505, que la ruta traduce a 409", async () => {
      await assert.rejects(() => reportar(db, ana, anuncioA), rechazo("23505", /reports_reporter_target_unique/));
    });

    await check("ninguna otra columna se puede mandar, ni con su valor por defecto", async () => {
      const filas = await cuantos(db, "public.reports");
      const otras = (await todasLasColumnas(db)).filter((c) => !delCliente.includes(c));
      assert.ok(otras.length > 0);
      for (const columna of otras) {
        await assert.rejects(
          () => como(db, beto, "authenticated", () => db.query(
            `INSERT INTO public.reports (reporter_id, target_type, target_id, reason, ${columna})
             VALUES ($1, 'listing', $2, 'spam', DEFAULT)`, [beto, anuncioB])),
          SIN_PRIVILEGIO,
          `authenticated pudo mandar ${columna}`,
        );
      }
      assert.equal(await cuantos(db, "public.reports"), filas);
    });

    await check("nadie reporta a nombre de otra persona ni sin sesion", async () => {
      await assert.rejects(() => reportar(db, beto, anuncioB, "spam", ana), rechazo("42501", /row-level security/));
      await assert.rejects(
        () => como(db, null, "anon", () => db.query(
          `INSERT INTO public.reports (reporter_id, target_type, target_id, reason)
           VALUES ($1, 'listing', $2, 'spam')`, [ana, anuncioB])),
        SIN_PRIVILEGIO,
      );
    });

    await check("el ocultado automatico sigue igual: tres reportes, o uno de seguridad infantil", async () => {
      await reportar(db, beto, anuncioA);
      assert.equal(await oculto(db, anuncioA), false);
      await reportar(db, caro, anuncioA);
      assert.equal(await oculto(db, anuncioA), true);

      assert.equal(await oculto(db, anuncioC), false);
      const id = await reportar(db, ana, anuncioC, "child_safety");
      assert.equal(await oculto(db, anuncioC), true);
      const { rows } = await db.query("SELECT 1 FROM public.critical_reports WHERE report_id = $1", [id]);
      assert.equal(rows.length, 1);
    });

    await check("la reversion deja los permisos como estaban, limpia el ledger y se puede repetir", async () => {
      await comoDueno(db, reversion);
      assert.deepEqual(await privilegios(db), antes);
      assert.equal(await cuantos(db, "supabase_migrations.schema_migrations"), 0);
      await comoDueno(db, reversion);
      assert.deepEqual(await privilegios(db), antes);
    });

    await check("si queda otro permiso de INSERT, la migracion se niega y no deja nada a medias", async () => {
      await db.exec("CREATE ROLE grupo; GRANT INSERT ON public.reports TO grupo; GRANT grupo TO authenticated;");
      const conGrupo = await privilegios(db);
      await assert.rejects(() => aplicar(db), /authenticated tenia que quedar con INSERT en/);
      assert.deepEqual(await privilegios(db), conGrupo);
      assert.equal(await cuantos(db, "supabase_migrations.schema_migrations"), 0);
    });
  } finally {
    await db.close();
  }
  console.log(`\nOK ${checks} comprobaciones`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
