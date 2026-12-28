// PostgreSQL en WASM, sin red, cuentas ni llaves reales.
//
// 20261226000000_respuestas_rapidas: cada persona guarda hasta 20 respuestas rapidas, las ve y las cambia solo ella, y
// se van con su cuenta. Las cuentas entran con los permisos que Supabase da por defecto, que son los que hay que quitar.
//
//   pnpm exec tsx scripts/test-respuestas-rapidas-sql.ts
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const root = fileURLToPath(new URL("../", import.meta.url));
const leer = async (ruta: string) => (await readFile(path.join(root, ruta), "utf8")).replaceAll("\r\n", "\n");
const sinTransaccion = (sql: string) => sql.replace(/^\s*(BEGIN|COMMIT);\s*$/gm, "");
const MIGRACION = "supabase/migrations/20261226000000_respuestas_rapidas.sql";
const REVERSION = "docs/rollback/20261226000000_respuestas_rapidas_rollback.sql";

const ANA = "00000000-0000-4000-8000-00000000000a";
const BETO = "00000000-0000-4000-8000-00000000000b";

type Fila = Record<string, unknown>;
let db: PGlite;

/** Corre una consulta como la app. Devuelve las filas, o el codigo del error. */
async function como(persona: string | null, sql: string, rol = "authenticated"): Promise<Fila[] | string> {
  await db.exec(`BEGIN; SET LOCAL ROLE ${rol}; SELECT set_config('request.jwt.claim.sub', '${persona ?? ""}', true);`);
  try {
    const { rows } = await db.query<Fila>(sql);
    await db.exec("COMMIT");
    return rows;
  } catch (error) {
    await db.exec("ROLLBACK");
    return (error as { code: string }).code;
  }
}

const guardar = (persona: string, nombre: string, texto = "Hola") =>
  como(persona, `INSERT INTO public.respuestas_rapidas (nombre, texto) VALUES ('${nombre}', '${texto}') RETURNING user_id`);
const cuantas = async (persona: string) =>
  (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM public.respuestas_rapidas WHERE user_id = $1", [persona])).rows[0]!.n;

before(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
    CREATE SCHEMA auth; GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE SCHEMA supabase_migrations;
    CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY);
    CREATE TABLE public.profiles (id uuid PRIMARY KEY);`);
  await db.exec(`BEGIN; ${await leer(MIGRACION)} COMMIT;`);
});
after(() => db.close());
beforeEach(async () => {
  await db.exec(`DELETE FROM public.profiles; INSERT INTO public.profiles VALUES ('${ANA}'), ('${BETO}');`);
});

test("cada quien ve solo las suyas", async () => {
  assert.deepEqual(await guardar(ANA, "Horario", "Abro de 9 a 6"), [{ user_id: ANA }]);
  assert.deepEqual(await como(ANA, "SELECT nombre, texto FROM public.respuestas_rapidas"), [{ nombre: "Horario", texto: "Abro de 9 a 6" }]);
  assert.deepEqual(await como(BETO, "SELECT nombre FROM public.respuestas_rapidas"), []);
  assert.equal(await como(null, "SELECT nombre FROM public.respuestas_rapidas", "anon"), "42501");
});

test("nadie cambia ni borra las de otra persona, ni las guarda a su nombre", async () => {
  await guardar(ANA, "Horario");
  assert.deepEqual(await como(BETO, "UPDATE public.respuestas_rapidas SET texto = 'x' RETURNING id"), []);
  assert.deepEqual(await como(BETO, "DELETE FROM public.respuestas_rapidas RETURNING id"), []);
  assert.equal(await como(BETO, `INSERT INTO public.respuestas_rapidas (user_id, nombre, texto) VALUES ('${ANA}', 'a', 'b')`), "42501");
  assert.equal(await como(ANA, `UPDATE public.respuestas_rapidas SET user_id = '${BETO}'`), "42501");
  assert.equal(await cuantas(ANA), 1);
  assert.deepEqual(await como(ANA, "UPDATE public.respuestas_rapidas SET texto = 'Cierro a las 6' RETURNING texto"), [{ texto: "Cierro a las 6" }]);
  assert.equal(((await como(ANA, "DELETE FROM public.respuestas_rapidas RETURNING id")) as Fila[]).length, 1);
});

test("hasta 20 por persona, y borrar una deja lugar", async () => {
  for (let i = 1; i <= 20; i++) assert.deepEqual(await guardar(ANA, `r${i}`), [{ user_id: ANA }], `la ${i}`);
  assert.equal(await guardar(ANA, "r21"), "PT409");
  // El tope es de cada quien.
  assert.deepEqual(await guardar(BETO, "r21"), [{ user_id: BETO }]);
  await como(ANA, "DELETE FROM public.respuestas_rapidas WHERE nombre = 'r3'");
  assert.deepEqual(await guardar(ANA, "r21"), [{ user_id: ANA }]);
  // Varias en una sola instruccion tampoco lo pasan.
  await db.exec("DELETE FROM public.respuestas_rapidas");
  assert.equal(await como(ANA, "INSERT INTO public.respuestas_rapidas (nombre, texto) SELECT 'n' || i, 'x' FROM generate_series(1, 21) i"), "PT409");
  assert.equal(await cuantas(ANA), 0);
});

test("el nombre no se repite entre las propias; entre personas, si", async () => {
  await guardar(ANA, "Horario");
  assert.equal(await guardar(ANA, "HORARIO"), "23505");
  assert.deepEqual(await guardar(BETO, "Horario"), [{ user_id: BETO }]);
});

test("ni vacias ni mas largas que la caja", async () => {
  for (const [nombre, texto] of [["", "x"], [" a", "x"], ["a".repeat(41), "x"], ["a", "  "], ["a", "x".repeat(1001)]] as const) {
    assert.equal(await guardar(ANA, nombre, texto), "23514", JSON.stringify([nombre.length, texto.length]));
  }
  assert.deepEqual(await guardar(ANA, "a".repeat(40), "x".repeat(1000)), [{ user_id: ANA }]);
});

test("se van con la cuenta", async () => {
  await guardar(ANA, "Horario");
  await guardar(BETO, "Horario");
  await db.exec(`DELETE FROM public.profiles WHERE id = '${ANA}'`);
  assert.deepEqual([await cuantas(ANA), await cuantas(BETO)], [0, 1]);
});

test("la reversion no deja nada", async () => {
  await db.exec(`BEGIN; INSERT INTO supabase_migrations.schema_migrations VALUES ('20261226000000'); ${sinTransaccion(await leer(REVERSION))}`);
  try {
    const { rows } = await db.query(`SELECT to_regclass('public.respuestas_rapidas') AS tabla, to_regproc('public.respuestas_rapidas_tope') AS funcion,
      (SELECT count(*)::int FROM supabase_migrations.schema_migrations) AS registro`);
    assert.deepEqual(rows, [{ tabla: null, funcion: null, registro: 0 }]);
  } finally {
    await db.exec("ROLLBACK");
  }
});
