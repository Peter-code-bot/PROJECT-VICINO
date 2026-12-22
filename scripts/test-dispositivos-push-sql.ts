// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Avisos por dispositivo (20261222001500): la app sigue guardando el token en
// profiles.fcm_token y un trigger lo pasa a dispositivos_push, que es lo que lee
// send-push. Aqui se fija de quien es cada telefono despues de entrar, cambiar
// de cuenta, salir y cerrar sesiones, y que el cliente no toca la tabla.
//
// profiles, su politica de UPDATE y sus permisos salen de las migraciones. Las
// aplica `dueno`, un rol como el postgres de Supabase: sin superusuario y sin
// ser dueno del esquema auth.
//
//   pnpm exec tsx scripts/test-dispositivos-push-sql.ts
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const root = fileURLToPath(new URL("../", import.meta.url));
const leer = async (archivo: string) =>
  (await readFile(path.join(root, archivo), "utf8")).replaceAll("\r\n", "\n");

const VERSION = "20261222001500";
const MIGRACION = `supabase/migrations/${VERSION}_dispositivos_push.sql`;
const REVERSION = `docs/rollback/${VERSION}_dispositivos_push_rollback.sql`;

const cuenta = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const sesion = (n: number) => `10000000-0000-4000-8000-00000000000${n}`;
/** A entra en dos telefonos y vuelve a entrar en el primero; B y C, en uno. */
const [A, B, C] = [cuenta(1), cuenta(2), cuenta(3)];
const [A1, A2, A3, B1, C1] = [sesion(1), sesion(2), sesion(3), sesion(4), sesion(5)];
const NOMBRES: Record<string, string> = { [A]: "A", [B]: "B", [C]: "C", [A1]: "A1", [A2]: "A2", [A3]: "A3", [B1]: "B1", [C1]: "C1" };

const db = new PGlite();
let comprobadas = 0;
/** Cada caso vive en su transaccion y no deja nada. */
async function caso(nombre: string, fn: () => Promise<void>) {
  await db.exec("BEGIN");
  try {
    await fn();
    comprobadas++;
    console.log(`PASS ${nombre}`);
  } finally {
    await db.exec("ROLLBACK");
  }
}

type Fila = Record<string, unknown>;
type Sesion = { sub: string; session_id?: string };

/** Como PostgREST o GoTrue: otro rol y, si hay sesion, sus claims. Lo que falla no rompe el caso. */
async function como(rol: string, claims: Sesion | null, sql: string, params: unknown[] = []): Promise<Fila[]> {
  await db.exec(`SAVEPOINT intento; SET LOCAL ROLE ${rol}`);
  await db.query("SELECT set_config('request.jwt.claims', $1, true)", [JSON.stringify({ role: rol, ...claims })]);
  try {
    const { rows } = await db.query<Fila>(sql, params);
    await db.exec("RESET ROLE; RELEASE SAVEPOINT intento");
    return rows;
  } catch (error) {
    await db.exec("ROLLBACK TO SAVEPOINT intento; RELEASE SAVEPOINT intento");
    throw error;
  }
}

/** El UPDATE de la app (usePushNotifications.ts, puertos.ts y signOut). Devuelve cuantas filas toco. */
const escribirToken = async (quien: string, desde: string, token: string | null, fila = quien) =>
  (await como("authenticated", { sub: quien, session_id: desde },
    "UPDATE public.profiles SET fcm_token = $1 WHERE id = $2 RETURNING id", [token, fila])).length;
const registrar = async (quien: string, desde: string, token: string) =>
  assert.equal(await escribirToken(quien, desde, token), 1);
const soltar = async (quien: string, desde: string) => assert.equal(await escribirToken(quien, desde, null), 1);
/** GoTrue borra las filas de auth.sessions al cerrar sesion. */
const cerrarSesiones = (...ids: string[]) =>
  como("supabase_auth_admin", null, "DELETE FROM auth.sessions WHERE id = ANY($1::uuid[])", [ids]);

/** token -> cuenta y sesion que lo tienen. */
const telefonos = async () => Object.fromEntries(
  (await db.query<{ token: string; user_id: string; sesion_id: string | null }>(
    "SELECT token, user_id, sesion_id FROM public.dispositivos_push ORDER BY token",
  )).rows.map((d) => [d.token, `${NOMBRES[d.user_id]} en ${d.sesion_id ? NOMBRES[d.sesion_id] : "sin sesion"}`]));
const columna = async (quien: string) =>
  (await db.query<{ t: string | null }>("SELECT fcm_token AS t FROM public.profiles WHERE id = $1", [quien])).rows[0]?.t;

const codigo = (esperado: string) => (error: { code?: string }) => error.code === esperado;

/** Triggers, politicas y permisos de profiles, y lo que hay en public: la reversion lo deja igual. */
const estado = async () => (await db.query<{ e: string }>(`
  SELECT e FROM (
    SELECT 'trigger ' || tgname || ' ' || tgfoid::regprocedure::text AS e
      FROM pg_trigger WHERE tgrelid = 'public.profiles'::regclass AND NOT tgisinternal
    UNION ALL SELECT 'politica ' || polname FROM pg_policy WHERE polrelid = 'public.profiles'::regclass
    UNION ALL SELECT 'permisos ' || relname || ' ' || coalesce(relacl::text, '-')
      FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'
    UNION ALL SELECT 'permisos de columna ' || attname || ' ' || attacl::text
      FROM pg_attribute WHERE attrelid = 'public.profiles'::regclass AND attacl IS NOT NULL
    UNION ALL SELECT 'funcion ' || oid::regprocedure::text FROM pg_proc WHERE pronamespace = 'public'::regnamespace
  ) x ORDER BY e COLLATE "C"`)).rows.map((fila) => fila.e);

/** Corre SQL como el dueno de las tablas, dentro del caso o en su propia transaccion. */
const comoDueno = (sql: string) => db.exec(`SET LOCAL ROLE dueno;\n${sql}\nRESET ROLE;`);

async function montarBase() {
  await db.exec(`
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
    CREATE ROLE supabase_auth_admin NOLOGIN;
    CREATE ROLE dueno NOLOGIN NOSUPERUSER BYPASSRLS;
    GRANT USAGE, CREATE ON SCHEMA public TO dueno;
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    CREATE SCHEMA auth AUTHORIZATION supabase_auth_admin;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role, dueno;
    CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS
      $$ SELECT nullif(current_setting('request.jwt.claims', true), '')::jsonb $$;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT (auth.jwt() ->> 'sub')::uuid $$;
    CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, raw_user_meta_data jsonb);
    CREATE TABLE auth.sessions (id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE);
    ALTER TABLE auth.users OWNER TO supabase_auth_admin;
    ALTER TABLE auth.sessions OWNER TO supabase_auth_admin;
    ALTER TABLE auth.sessions ENABLE ROW LEVEL SECURITY;
    GRANT ALL ON auth.users TO dueno;
    -- Los que tiene postgres en staging y en produccion (21-dic-2026).
    GRANT SELECT, UPDATE, REFERENCES ON auth.sessions TO dueno;
    CREATE SCHEMA supabase_migrations;
    CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY);
    GRANT USAGE ON SCHEMA supabase_migrations TO dueno;
    GRANT ALL ON supabase_migrations.schema_migrations TO dueno;

    BEGIN; SET LOCAL ROLE dueno;
    -- Lo que crea postgres en public nace con permisos para el cliente.
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    CREATE TYPE public.trust_level AS ENUM ('nuevo', 'verificado', 'confiable', 'estrella', 'elite');
    CREATE TYPE public.app_role AS ENUM ('admin', 'moderator', 'user');
    CREATE FUNCTION public.handle_updated_at() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN NEW.updated_at = now(); RETURN NEW; END $$;
    COMMIT;
  `);
  const optimizada = (await leer("supabase/migrations/20260602000001_optimize_rls_performance.sql"))
    .match(/ALTER POLICY "Users can update own profile"[\s\S]*?;/);
  assert.ok(optimizada, "20260602000001 ya no trae la politica de UPDATE de profiles");
  for (const sql of [
    await leer("supabase/migrations/20260320000002_profiles.sql"),
    optimizada[0],
    await leer("supabase/migrations/20260604000001_add_fcm_token.sql"),
    await leer("supabase/migrations/20260826240000_reconciliar_column_locks_de_profiles.sql"),
  ]) await db.exec(`BEGIN; SET LOCAL ROLE dueno;\n${sql}\nCOMMIT;`);
  for (const id of [A, B, C]) await db.query("INSERT INTO auth.users (id, email) VALUES ($1, $2)", [id, `${id}@example.invalid`]);
  for (const [id, quien] of [[A1, A], [A2, A], [B1, B], [C1, C]]) await db.query("INSERT INTO auth.sessions VALUES ($1, $2)", [id, quien]);
}

async function main() {
  await montarBase();
  const migracion = await leer(MIGRACION);
  const reversion = (await leer(REVERSION)).replace(/^(BEGIN|COMMIT);$/gm, "");
  const ponerToken = (quien: string, token: string) =>
    db.query("UPDATE public.profiles SET fcm_token = $1 WHERE id = $2", [token, quien]);

  await caso("los tokens que ya habia pasan a la tabla; uno en dos cuentas no es de ninguna", async () => {
    await ponerToken(A, "compartido");
    await ponerToken(B, "compartido");
    await ponerToken(C, "propio");
    await comoDueno(migracion);
    assert.deepEqual(await telefonos(), { propio: "C en sin sesion" });
    assert.deepEqual([await columna(A), await columna(B), await columna(C)], [null, null, "propio"]);
    await registrar(C, C1, "propio"); // al abrir la app queda ligado a su sesion
    assert.deepEqual(await telefonos(), { propio: "C en C1" });
  });

  await caso("el token de una cuenta sin sesiones abiertas no se copia", async () => {
    await ponerToken(B, "abierta");
    await ponerToken(C, "cerrada");
    await cerrarSesiones(C1);
    await comoDueno(migracion);
    assert.deepEqual(await telefonos(), { abierta: "B en sin sesion" });
  });

  await caso("un telefono que venia de la columna tambien se suelta", async () => {
    await ponerToken(C, "propio");
    await comoDueno(migracion);
    await soltar(C, C1);
    assert.deepEqual(await telefonos(), {});
  });

  await caso("al abrir la cuenta en otro telefono, el que venia de la columna deja de sonar, como hasta ahora", async () => {
    await ponerToken(A, "viejo");
    await ponerToken(C, "de C");
    await comoDueno(migracion);
    await cerrarSesiones(A1);
    await registrar(A, A1, "de una sesion cerrada"); // no registra, y tampoco quita
    assert.deepEqual(await telefonos(), { "de C": "C en sin sesion", viejo: "A en sin sesion" });
    await registrar(A, A2, "nuevo");
    assert.deepEqual(await telefonos(), { "de C": "C en sin sesion", nuevo: "A en A2" });
  });

  const antes = await estado();
  await db.exec("BEGIN");
  await comoDueno(migracion);
  await db.exec("COMMIT");

  await caso("el token que tenia A, registrado en B, queda solo en B", async () => {
    await registrar(A, A1, "t1");
    await registrar(B, B1, "t1");
    assert.deepEqual(await telefonos(), { t1: "B en B1" });
    assert.deepEqual([await columna(A), await columna(B)], [null, "t1"]);
  });

  await caso("una cuenta tiene todos sus telefonos y soltar uno no toca el otro", async () => {
    await registrar(A, A1, "t1");
    await registrar(A, A2, "t2");
    assert.deepEqual(await telefonos(), { t1: "A en A1", t2: "A en A2" });
    await soltar(A, A1);
    assert.deepEqual(await telefonos(), { t2: "A en A2" });
  });

  await caso("si B toma un telefono de A, A conserva el otro", async () => {
    for (const [tomado, queda, donde] of [["t1", "t2", "A2"], ["t2", "t1", "A1"]] as const) {
      await registrar(A, A1, "t1");
      await registrar(A, A2, "t2");
      await registrar(B, B1, tomado);
      assert.deepEqual(await telefonos(), { [tomado]: "B en B1", [queda]: `A en ${donde}` });
    }
  });

  await caso("soltar tarde desde A no le quita a B el telefono que ya registro", async () => {
    await registrar(A, A1, "t1");
    await registrar(B, B1, "t1");
    await soltar(A, A1);
    assert.deepEqual(await telefonos(), { t1: "B en B1" });
  });

  await caso("cerrar una sesion quita su telefono, y cerrarlas todas, todos", async () => {
    await registrar(A, A1, "t1");
    await registrar(A, A2, "t2");
    await registrar(B, B1, "t3");
    await cerrarSesiones(A1);
    assert.deepEqual(await telefonos(), { t2: "A en A2", t3: "B en B1" });
    await cerrarSesiones(A1, A2);
    assert.deepEqual(await telefonos(), { t3: "B en B1" });
  });

  await caso("volver a entrar registra el telefono aunque su token no haya cambiado", async () => {
    await registrar(A, A1, "t1");
    await cerrarSesiones(A1);
    await db.query("INSERT INTO auth.sessions VALUES ($1, $2)", [A3, A]);
    assert.equal(await columna(A), "t1");
    await registrar(A, A3, "t1");
    assert.deepEqual(await telefonos(), { t1: "A en A3" });
  });

  await caso("volver a abrir la app pone el telefono como el mas reciente", async () => {
    await registrar(A, A1, "t1");
    await registrar(A, A2, "t2");
    await db.exec("UPDATE public.dispositivos_push SET registrado_en = '2026-01-01' WHERE user_id IS NOT NULL");
    await registrar(A, A1, "t1");
    const { rows } = await db.query<{ token: string }>("SELECT token FROM public.dispositivos_push ORDER BY registrado_en DESC");
    assert.deepEqual(rows.map((d) => d.token), ["t1", "t2"]);
  });

  await caso("una sesion ya cerrada no registra, y el token deja a quien lo tenia", async () => {
    await registrar(A, A1, "t1");
    await registrar(A, A2, "t2");
    await cerrarSesiones(B1);
    await registrar(B, B1, "t1");
    assert.deepEqual(await telefonos(), { t2: "A en A2" });
  });

  await caso("sin sesion no hay telefono: ni el servidor ni un JWT sin session_id registran", async () => {
    await registrar(A, A1, "t1");
    await como("service_role", null, "UPDATE public.profiles SET fcm_token = 'del servidor' WHERE id = $1", [A]);
    await como("authenticated", { sub: B }, "UPDATE public.profiles SET fcm_token = 'sin session_id' WHERE id = $1", [B]);
    assert.deepEqual(await telefonos(), { t1: "A en A1" });
  });

  await caso("cuando FCM cambia el token, el telefono se queda solo con el nuevo", async () => {
    await registrar(A, A1, "viejo");
    await registrar(A, A1, "nuevo");
    assert.deepEqual(await telefonos(), { nuevo: "A en A1" });
  });

  await caso("un token muerto se quita, por la columna o por la tabla, sin tocar los demas", async () => {
    await registrar(A, A1, "t1");
    await registrar(A, A2, "t2");
    await como("service_role", null, "UPDATE public.profiles SET fcm_token = NULL WHERE id = $1 AND fcm_token = 't2'", [A]);
    assert.deepEqual(await telefonos(), { t1: "A en A1" });
    await como("service_role", null, "DELETE FROM public.dispositivos_push WHERE user_id = $1 AND token = 't1'", [A]);
    assert.deepEqual(await telefonos(), {});
  });

  await caso("un token vacio suelta, y uno demasiado largo se rechaza sin cambiar nada", async () => {
    await registrar(A, A1, "t1");
    await assert.rejects(escribirToken(A, A1, "x".repeat(2049)), codigo("23514"));
    assert.deepEqual(await telefonos(), { t1: "A en A1" });
    await registrar(A, A1, "");
    assert.deepEqual(await telefonos(), {});
  });

  await caso("nadie registra ni suelta telefonos en la cuenta de otra persona", async () => {
    await registrar(A, A1, "t1");
    assert.equal(await escribirToken(B, B1, "t2", A), 0);
    assert.equal(await escribirToken(B, B1, null, A), 0);
    assert.deepEqual(await telefonos(), { t1: "A en A1" });
  });

  await caso("cambiar la foto no toca los telefonos, y borrar la cuenta los borra", async () => {
    await registrar(A, A1, "t1");
    await registrar(B, B1, "t2");
    await como("authenticated", { sub: A, session_id: A1 }, "UPDATE public.profiles SET foto = 'x' WHERE id = $1", [A]);
    assert.deepEqual(await telefonos(), { t1: "A en A1", t2: "B en B1" });
    await como("supabase_auth_admin", null, "DELETE FROM auth.users WHERE id = $1", [A]);
    assert.deepEqual(await telefonos(), { t2: "B en B1" });
  });

  await caso("el cliente no lee ni escribe la tabla", async () => {
    await registrar(A, A1, "t1");
    for (const rol of ["anon", "authenticated"]) {
      for (const sql of [
        "SELECT token FROM public.dispositivos_push",
        `INSERT INTO public.dispositivos_push (token, user_id) VALUES ('x', '${A}')`,
        `UPDATE public.dispositivos_push SET user_id = '${A}' WHERE token = 't1'`,
        "DELETE FROM public.dispositivos_push WHERE token = 't1'",
      ]) await assert.rejects(como(rol, { sub: A, session_id: A1 }, sql), codigo("42501"), `${rol}: ${sql}`);
      const { rows } = await db.query<{ puede: boolean }>(
        "SELECT has_function_privilege($1, 'public.sincronizar_dispositivo_push()', 'EXECUTE') AS puede", [rol]);
      assert.equal(rows[0]?.puede, false);
    }
  });

  await caso("send-push lee y borra telefonos, y nada mas", async () => {
    await registrar(A, A1, "t1");
    assert.equal((await como("service_role", null, "SELECT token FROM public.dispositivos_push")).length, 1);
    for (const sql of [
      `INSERT INTO public.dispositivos_push (token, user_id) VALUES ('x', '${B}')`,
      `UPDATE public.dispositivos_push SET user_id = '${B}' WHERE token = 't1'`,
    ]) await assert.rejects(como("service_role", null, sql), codigo("42501"), sql);
  });

  await caso("repetir la migracion falla sin cambiar nada", async () => {
    await registrar(A, A1, "t1");
    const instalada = await estado();
    await db.exec("SAVEPOINT otra_vez");
    await assert.rejects(comoDueno(migracion), codigo("42P07"));
    await db.exec("ROLLBACK TO SAVEPOINT otra_vez");
    assert.deepEqual(await estado(), instalada);
    assert.deepEqual(await telefonos(), { t1: "A en A1" });
  });

  await caso("la reversion deja la base como estaba y los tokens en la columna", async () => {
    await registrar(A, A1, "t1");
    await db.query("INSERT INTO supabase_migrations.schema_migrations VALUES ($1)", [VERSION]);
    await comoDueno(reversion);
    assert.deepEqual(await estado(), antes);
    assert.equal(await columna(A), "t1");
    assert.equal((await db.query("SELECT 1 FROM supabase_migrations.schema_migrations")).rows.length, 0);
  });

  await db.close();
  console.log(`\nOK ${comprobadas} casos`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
