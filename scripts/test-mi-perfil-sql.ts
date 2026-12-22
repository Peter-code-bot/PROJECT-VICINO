// PostgreSQL en WASM, sin red, cuentas ni llaves reales.
//
// La persona lee su propio perfil con public.mi_perfil() (20261225000000). El alta, los intereses y los avisos se piden
// a esa funcion y no a la tabla: un sitio nuevo que los pida a profiles falla aqui.
//
//   pnpm exec tsx scripts/test-mi-perfil-sql.ts
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const root = fileURLToPath(new URL("../", import.meta.url));
const MIGRACION = "supabase/migrations/20261225000000_mi_perfil.sql";
const REVERSION = "docs/rollback/20261225000000_mi_perfil_rollback.sql";

const DE_LA_FUNCION = ["intereses", "notification_preferences", "has_seen_onboarding", "alta_vendedor_paso", "onboarding_camino",
  "onboarding_paso", "onboarding_revision"];
const PUBLICAS = ["id", "username", "nombre", "bio", "foto", "es_vendedor", "seller_type", "categoria_negocio", "nombre_negocio",
  "descripcion_negocio", "metodos_pago_aceptados"];
const CERRADAS = ["email", "telefono", "rfc", "ubicacion_lat", "ubicacion_lng", "fcm_token"];

const ANA = "00000000-0000-4000-8000-00000000000a";
const BETO = "00000000-0000-4000-8000-00000000000b";
const SIN_PERFIL = "00000000-0000-4000-8000-00000000000c";

type Fila = Record<string, unknown>;
let db: PGlite;

const leer = async (ruta: string) => (await readFile(path.join(root, ruta), "utf8")).replaceAll("\r\n", "\n");
const sinTransaccion = (sql: string) => sql.replace(/^\s*(BEGIN|COMMIT);\s*$/gm, "");

/** Corre una consulta como la app: con el rol de la API y la persona en el token. Devuelve las filas o el codigo del error. */
async function como(persona: string | null, sql: string, rol = "authenticated"): Promise<Fila[] | string> {
  await db.exec(`BEGIN; SET LOCAL ROLE ${rol}; SELECT set_config('request.jwt.claims', '${persona ? JSON.stringify({ sub: persona }) : ""}', true);`);
  try {
    return (await db.query<Fila>(sql)).rows;
  } catch (error) {
    return (error as { code: string }).code;
  } finally {
    await db.exec("ROLLBACK");
  }
}

/** Todo el codigo de la web, sin pruebas. */
async function codigoDeLaWeb(): Promise<Array<{ archivo: string; texto: string }>> {
  const salida: Array<{ archivo: string; texto: string }> = [];
  for (const carpeta of ["app", "components", "hooks", "lib"]) {
    const base = path.join(root, "apps/web", carpeta);
    for (const nombre of await readdir(base, { recursive: true })) {
      if (!/\.tsx?$/.test(nombre) || /\.(test|spec)\./.test(nombre) || /[\\/]pruebas[\\/]/.test(nombre)) continue;
      salida.push({ archivo: `${carpeta}/${nombre.replaceAll("\\", "/")}`, texto: await readFile(path.join(base, nombre), "utf8") });
    }
  }
  return salida;
}

/** Cuales de esas columnas pide un archivo a la tabla profiles: en su consulta, por una constante o incrustadas en otra. */
function pedidasALaTabla(texto: string): string[] {
  const constantes = new Map([...texto.matchAll(/const (\w+)\s*(?::[^=]+)?=\s*["'`]([^"'`]*)["'`]/g)].map(([, nombre, valor]) => [nombre!, valor!]));
  const trozos = [
    ...[...texto.matchAll(/from\(\s*["'`]profiles["'`]\s*\)([\s\S]*?)(?=;|\.from\(|\.rpc\(|$)/g)].map(([, cadena]) => cadena!),
    ...[...texto.matchAll(/\bprofiles(?:!\w+)*\s*\(([^()]*)\)/g)].map(([, columnas]) => columnas!),
  ].map((trozo) => trozo.replace(/\b\w+\b/g, (palabra) => constantes.get(palabra) ?? palabra));
  return DE_LA_FUNCION.filter((columna) => trozos.some((trozo) => new RegExp(`\\b${columna}\\b`).test(trozo.replace(/\/\/.*$/gm, ""))));
}

before(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    -- Como en Supabase: una funcion nueva nace abierta para los tres roles de la API.
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
    CREATE SCHEMA auth; GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      $$ SELECT (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
    CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY, name text);
    CREATE TABLE public.profiles (
      id uuid PRIMARY KEY, username text NOT NULL, nombre text NOT NULL DEFAULT '', bio text, foto text, es_vendedor boolean DEFAULT false,
      seller_type text DEFAULT 'casual', categoria_negocio text, nombre_negocio text, descripcion_negocio text, metodos_pago_aceptados text,
      intereses text[], notification_preferences jsonb NOT NULL DEFAULT '{}', has_seen_onboarding boolean NOT NULL DEFAULT false,
      alta_vendedor_paso text, onboarding_camino text, onboarding_paso text, onboarding_revision integer NOT NULL DEFAULT 0,
      email text, telefono text, rfc text, ubicacion_lat double precision, ubicacion_lng double precision, fcm_token text);
    ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
    CREATE POLICY ver ON public.profiles FOR SELECT USING (true);
    CREATE POLICY cambiar ON public.profiles FOR UPDATE USING ((SELECT auth.uid()) = id) WITH CHECK ((SELECT auth.uid()) = id);
    GRANT SELECT (${[...PUBLICAS, ...DE_LA_FUNCION].join(", ")}) ON public.profiles TO authenticated;
    GRANT SELECT (${PUBLICAS.join(", ")}) ON public.profiles TO anon;
    GRANT UPDATE (foto, fcm_token) ON public.profiles TO authenticated;
    INSERT INTO public.profiles (id, username, nombre, es_vendedor, intereses, notification_preferences, has_seen_onboarding,
      alta_vendedor_paso, onboarding_camino, onboarding_paso, onboarding_revision, email, telefono) VALUES
      ('${ANA}', 'ana', 'Ana', true, '{pan,flores}', '{"mensajes": false}', true, 'publicacion', 'vender', 'pagos', 7, 'ana@example.invalid', '2220000001'),
      ('${BETO}', 'beto', 'Beto', false, '{libros}', '{}', false, NULL, 'explorar', 'bio', 2, 'beto@example.invalid', '2220000002');
  `);
  await db.exec(await leer(MIGRACION));
});

after(async () => {
  await db.close();
});

test("cada quien recibe su fila, igual que la que lee hoy en la tabla", async () => {
  const columnas = [...PUBLICAS, ...DE_LA_FUNCION].join(", ");
  for (const persona of [ANA, BETO]) {
    const propia = await como(persona, `SELECT ${columnas} FROM public.mi_perfil()`);
    assert.deepEqual(propia, (await db.query<Fila>(`SELECT ${columnas} FROM public.profiles WHERE id = $1`, [persona])).rows);
    assert.equal(propia.length, 1);
  }
});

test("sin sesion no se puede llamar, y una sesion sin perfil recibe cero filas", async () => {
  assert.equal(await como(null, "SELECT * FROM public.mi_perfil()", "anon"), "42501");
  assert.deepEqual(await como(null, "SELECT * FROM public.mi_perfil()"), []);
  assert.deepEqual(await como(SIN_PERFIL, "SELECT * FROM public.mi_perfil()"), []);
});

test("devuelve solo lo que piden las pantallas: ni correo, ni telefono, ni ubicacion", async () => {
  const filas = await como(ANA, "SELECT * FROM public.mi_perfil()");
  assert.ok(Array.isArray(filas));
  assert.deepEqual(Object.keys(filas[0]!).sort(), [...PUBLICAS, ...DE_LA_FUNCION].sort());
  for (const columna of CERRADAS) assert.equal(await como(ANA, `SELECT ${columna} FROM public.mi_perfil()`), "42703", columna);
});

test("las llamadas de la web piden columnas que la funcion devuelve", async () => {
  const llamadas = (await codigoDeLaWeb()).flatMap(({ archivo, texto }) =>
    [...texto.matchAll(/\.rpc\(\s*["']mi_perfil["']\s*\)(?:\s*\.throwOnError\(\))?\s*\.select\(\s*"([^"]+)"/g)].map(([, columnas]) => ({ archivo, columnas: columnas! })));
  assert.ok(llamadas.length >= 7, `solo encontre ${llamadas.length}: ${llamadas.map(({ archivo }) => archivo).join(", ")}`);
  for (const { archivo, columnas } of llamadas) {
    const filas = await como(ANA, `SELECT ${columnas} FROM public.mi_perfil()`);
    assert.ok(Array.isArray(filas) && filas.length === 1, `${archivo} pide ${columnas}: ${String(filas)}`);
  }
});

test("la web pide el alta, los intereses y los avisos a la funcion, no a la tabla", async () => {
  // El buscador encuentra las tres formas de pedirlas, y no se confunde con la funcion ni con un comentario.
  assert.deepEqual(pedidasALaTabla('db.from("profiles").select("nombre, onboarding_paso").eq("id", u);'), ["onboarding_paso"]);
  assert.deepEqual(pedidasALaTabla('db.from("profiles").select("id").eq("has_seen_onboarding", true);'), ["has_seen_onboarding"]);
  assert.deepEqual(pedidasALaTabla('const C = "id, intereses"; db.from("profiles").select(C);'), ["intereses"]);
  assert.deepEqual(pedidasALaTabla('db.from("reviews").select("id, profiles!reviewer_id(nombre, intereses)");'), ["intereses"]);
  assert.deepEqual(pedidasALaTabla('db.from("profiles").select("nombre"); db.rpc("mi_perfil").select("intereses");'), []);
  const culpables = (await codigoDeLaWeb()).flatMap(({ archivo, texto }) => pedidasALaTabla(texto).map((columna) => `${archivo}: ${columna}`));
  assert.deepEqual(culpables, []);
});

test("la reversion quita la funcion y su registro", async () => {
  await db.exec("INSERT INTO supabase_migrations.schema_migrations VALUES ('20261225000000', 'mi_perfil')");
  await db.exec(sinTransaccion(await leer(REVERSION)));
  assert.equal(await como(ANA, "SELECT * FROM public.mi_perfil()"), "42883");
  assert.deepEqual((await db.query("SELECT 1 FROM supabase_migrations.schema_migrations")).rows, []);
  await db.exec(await leer(MIGRACION));
});
