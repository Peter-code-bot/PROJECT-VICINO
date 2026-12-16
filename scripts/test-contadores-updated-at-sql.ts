/** Los contadores del sistema y products_services.updated_at, en PGlite aislado.
 *
 * Copia de la tabla real lo que decide el caso: el trigger products_updated_at
 * tal como lo crea 20260320000004, public.handle_updated_at() de
 * 20260320000001 (la comparten otras tablas y no se toca) y una columna
 * generada: la tabla real tiene tres, y con ellas Postgres no deja que el WHEN
 * de un trigger BEFORE lea NEW entero. Aplica 20261214130000 como lo hace
 * scripts/apply-migration.mjs y despues su reversion de docs/rollback.
 *
 * SIN_ARREGLO=1 no aplica la migracion: los casos de los contadores salen en
 * rojo y los de control en verde.
 * Sin base remota, credenciales ni archivos .env. */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

const root = path.resolve(__dirname, "..");
const isolatedRequire = createRequire(path.join(root, "package.json"));
const { PGlite } = isolatedRequire(process.env.S04_PGLITE_MODULE ?? "@electric-sql/pglite");
const db = new PGlite();

const VERSION = "20261214130000";
const NOMBRE = "contadores_no_mueven_updated_at";
const MIGRACION = `supabase/migrations/${VERSION}_${NOMBRE}.sql`;
const REVERSION = `docs/rollback/${VERSION}_${NOMBRE}_rollback.sql`;
const SIN_ARREGLO = process.env.SIN_ARREGLO === "1";

const ID = "20000000-0000-4000-8000-000000000001";
const ANTES = new Date("2020-01-01T00:00:00Z").toISOString();
const A_MANO = new Date("2099-01-01T00:00:00Z").toISOString();
const VISTA = "UPDATE public.products_services SET vistas_count = COALESCE(vistas_count, 0) + 1 WHERE id = $1";

const leer = (ruta: string) => readFile(path.join(root, ruta), "utf8");

/** Trozo de un archivo del repo, de `desde` al primer `hasta` incluido. */
async function trozo(ruta: string, desde: string, hasta: string) {
  const sql = await leer(ruta);
  const inicio = sql.indexOf(desde);
  const fin = sql.indexOf(hasta, inicio);
  if (inicio < 0 || fin < 0) throw new Error(`no encuentro "${desde}" ... "${hasta}" en ${ruta}`);
  return sql.slice(inicio, fin + hasta.length);
}

async function preparar() {
  await db.exec(`
    CREATE SCHEMA supabase_migrations;
    CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY, name text);
    CREATE TABLE public.products_services (
      id uuid PRIMARY KEY,
      titulo text NOT NULL,
      descripcion text NOT NULL DEFAULT '',
      vistas_count integer DEFAULT 0,
      ventas_count integer DEFAULT 0,
      favoritos_count integer DEFAULT 0,
      updated_at timestamptz DEFAULT now(),
      search_vector tsvector GENERATED ALWAYS AS (to_tsvector('simple', titulo || ' ' || descripcion)) STORED
    );`);
  await db.exec(await trozo("supabase/migrations/20260320000001_extensions_enums.sql",
    "CREATE OR REPLACE FUNCTION handle_updated_at()", "LANGUAGE plpgsql;"));
  await db.exec(await trozo("supabase/migrations/20260320000004_products_services.sql",
    "CREATE TRIGGER products_updated_at", ";"));
}

/** Como scripts/apply-migration.mjs: el archivo y su fila del ledger, juntos. */
async function aplicarMigracion() {
  const sql = (await leer(MIGRACION)).trim().replace(/;\s*$/, "");
  await db.exec(`BEGIN;\n${sql};\nINSERT INTO supabase_migrations.schema_migrations (version, name)\n`
    + `VALUES ('${VERSION}', '${NOMBRE}');\nCOMMIT;`);
}

/** Deja la fila con updated_at = ANTES (y los contadores en NULL si se pide),
 * corre `sql` y devuelve updated_at. */
async function trasActualizar(sql: string, contadoresNulos = false): Promise<string> {
  await db.exec("DELETE FROM public.products_services");
  await db.query(contadoresNulos
    ? `INSERT INTO public.products_services (id, titulo, updated_at, vistas_count, ventas_count, favoritos_count)
       VALUES ($1, 'Pan de muerto', $2, NULL, NULL, NULL)`
    : "INSERT INTO public.products_services (id, titulo, updated_at) VALUES ($1, 'Pan de muerto', $2)", [ID, ANTES]);
  await db.query(sql, [ID]);
  const { rows } = await db.query("SELECT updated_at FROM public.products_services WHERE id = $1", [ID]);
  return new Date((rows[0] as { updated_at: string }).updated_at).toISOString();
}

const quieto = (valor: string, que: string) => assert.equal(valor, ANTES, `${que} movio updated_at`);
function movido(valor: string, que: string) {
  assert.notEqual(valor, ANTES, `${que} no movio updated_at`);
  assert.notEqual(valor, A_MANO, `${que} dejo el updated_at puesto a mano`);
}

async function definicion(): Promise<string> {
  const { rows } = await db.query(`SELECT pg_get_triggerdef(oid) AS d FROM pg_trigger
    WHERE tgrelid = 'public.products_services'::regclass AND tgname = 'products_updated_at' AND NOT tgisinternal`);
  assert.equal(rows.length, 1, "products_updated_at debe existir una sola vez");
  return (rows[0] as { d: string }).d;
}

const fallidos: string[] = [];
let pasaron = 0;
async function caso(nombre: string, run: () => Promise<void>) {
  try {
    await run();
    pasaron++;
    console.log(`PASS ${nombre}`);
  } catch (err) {
    fallidos.push(nombre);
    console.log(`FAIL ${nombre}\n     ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function main() {
  await preparar();
  if (!SIN_ARREGLO) await aplicarMigracion();

  await caso("una vista (increment_product_view) no mueve updated_at", async () => quieto(await trasActualizar(VISTA), "la vista"));
  await caso("una venta (trigger de confirmaciones) no mueve updated_at", async () => quieto(await trasActualizar(
    "UPDATE public.products_services SET ventas_count = ventas_count + 2 WHERE id = $1"), "la venta"));
  await caso("un favorito no mueve updated_at", async () => quieto(await trasActualizar(
    "UPDATE public.products_services SET favoritos_count = favoritos_count + 1 WHERE id = $1"), "el favorito"));
  await caso("control: editar el titulo mueve updated_at", async () => movido(await trasActualizar(
    "UPDATE public.products_services SET titulo = 'Pan de muerto relleno' WHERE id = $1"), "la edicion"));
  await caso("control: guardar sin cambios lo mueve, como antes", async () => movido(await trasActualizar(
    "UPDATE public.products_services SET titulo = titulo WHERE id = $1"), "guardar sin cambios"));
  await caso("control: un updated_at puesto a mano no se queda", async () => movido(await trasActualizar(
    `UPDATE public.products_services SET updated_at = '${A_MANO}' WHERE id = $1`), "el updated_at a mano"));
  await caso("control: ni junto con una vista", async () => movido(await trasActualizar(
    `UPDATE public.products_services SET vistas_count = vistas_count + 1, updated_at = '${A_MANO}' WHERE id = $1`),
    "el updated_at a mano con una vista"));
  await caso("con los contadores en NULL, una vista tampoco lo mueve", async () => quieto(await trasActualizar(VISTA, true),
    "la vista sobre un contador NULL"));
  await caso("control: con los contadores en NULL, guardar sin cambios lo mueve", async () => movido(await trasActualizar(
    "UPDATE public.products_services SET titulo = titulo WHERE id = $1", true), "guardar sin cambios con contadores NULL"));
  // Limitacion escrita en la cabecera de la migracion: hoy cada contador lo
  // suma su propia funcion, sola. Si alguien los junta, esta prueba avisa.
  await caso("limitacion documentada: un contador junto con otra columna no lo mueve", async () => quieto(await trasActualizar(
    "UPDATE public.products_services SET vistas_count = vistas_count + 1, titulo = 'Pan de muerto relleno' WHERE id = $1"),
    "un contador junto con el titulo"));

  if (!SIN_ARREGLO) {
    await caso("la migracion deja el trigger sobre handle_updated_at() con su condicion", async () => {
      const d = await definicion();
      assert.match(d, /BEFORE UPDATE ON (public\.)?products_services FOR EACH ROW WHEN /);
      assert.match(d, /EXECUTE FUNCTION (public\.)?handle_updated_at\(\)$/);
    });
    await caso("la reversion devuelve el trigger sin condicion y borra su registro", async () => {
      await db.exec(await leer(REVERSION));
      assert.doesNotMatch(await definicion(), / WHEN /);
      movido(await trasActualizar(VISTA), "la vista tras la reversion");
      const { rows } = await db.query("SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = $1", [VERSION]);
      assert.equal(rows.length, 0, "la fila del ledger sigue ahi");
    });
  }

  console.log(`\n${pasaron} pasaron, ${fallidos.length} fallaron${SIN_ARREGLO ? " (SIN_ARREGLO=1)" : ""}`);
  if (fallidos.length) {
    console.log(`FALLARON:\n - ${fallidos.join("\n - ")}`);
    process.exitCode = 1;
  }
  await db.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
