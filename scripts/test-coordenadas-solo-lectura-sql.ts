// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261227001200_coordenadas_solo_lectura: los sistemas de coordenadas de PostGIS solo los
// escribe la base. La tabla se levanta como la deja la extension: es de supabase_admin y todos los
// papeles tienen todos los permisos de tabla. La reparacion sale de la migracion que la creo.
//
//   pnpm exec tsx scripts/test-coordenadas-solo-lectura-sql.ts
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const root = fileURLToPath(new URL("../", import.meta.url));
const leer = async (archivo: string) => (await readFile(path.join(root, archivo), "utf8")).replace(/\r\n/g, "\n");
const NOMBRE = "20261227001200_coordenadas_solo_lectura";

const ESCRITURAS = {
  mete: "INSERT INTO public.spatial_ref_sys (srid) VALUES (999999)",
  cambia: "UPDATE public.spatial_ref_sys SET proj4text = '' WHERE srid = 4326",
  "cambia sin tocar ningun renglon": "UPDATE public.spatial_ref_sys SET proj4text = '' WHERE srid = -1",
  quita: "DELETE FROM public.spatial_ref_sys WHERE srid = 4326",
  vacia: "TRUNCATE public.spatial_ref_sys",
};

async function abrirBase() {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE ROLE supabase_admin; CREATE ROLE aplica;
    CREATE SCHEMA supabase_migrations; CREATE SCHEMA cron;
    CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY, name text);
    CREATE FUNCTION cron.schedule(text, text, text) RETURNS bigint LANGUAGE sql AS 'SELECT 1::bigint';
    CREATE FUNCTION cron.unschedule(text) RETURNS boolean LANGUAGE sql AS 'SELECT true';
    CREATE TABLE public.spatial_ref_sys (srid integer PRIMARY KEY, auth_name varchar(256), auth_srid integer,
      srtext varchar(2048), proj4text varchar(2048));
    ALTER TABLE public.spatial_ref_sys OWNER TO supabase_admin;
    INSERT INTO public.spatial_ref_sys VALUES
      (4326, 'EPSG', 4326, 'WGS 84', '+proj=longlat +datum=WGS84 +no_defs'), (3857, 'EPSG', 3857, 'Mercator', '+proj=merc');
    SET ROLE supabase_admin;
    GRANT ALL ON public.spatial_ref_sys TO postgres, aplica, anon, authenticated, service_role;
    RESET ROLE;`);
  await db.exec(await leer("supabase/migrations/20260826110000_spatial_ref_sys_selfheal.sql"));
  await db.exec("GRANT USAGE, CREATE ON SCHEMA vicino_guard TO aplica");
  return db;
}

/** Que pasa al correr algo con un papel. Todo se deshace. */
async function como(db: PGlite, papel: string, sql: string): Promise<string> {
  await db.exec(`BEGIN; SET LOCAL ROLE ${papel}`);
  try {
    await db.exec(sql);
    return "pasa";
  } catch (error) {
    return (error as { code?: string }).code ?? "sin codigo";
  } finally {
    await db.exec("ROLLBACK");
  }
}
const cuantas = async (db: PGlite) =>
  (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM public.spatial_ref_sys")).rows[0]!.n;

async function main() {
  const [migracion, regreso] = await Promise.all([
    leer(`supabase/migrations/${NOMBRE}.sql`),
    leer(`docs/rollback/${NOMBRE}_rollback.sql`),
  ]);
  /** Quien aplica no es superusuario ni dueno de la tabla: solo tiene permisos sobre ella. */
  const aplicar = (db: PGlite) => db.exec(`BEGIN; SET LOCAL ROLE aplica; ${migracion} COMMIT;`);
  const db = await abrirBase();
  let hechas = 0;
  const check = async (nombre: string, fn: () => Promise<void>) => {
    await fn();
    hechas += 1;
    console.log(`PASS ${nombre}`);
  };

  await check("se aplica sin ser dueno de la tabla, y se puede repetir", async () => {
    await aplicar(db);
    await aplicar(db);
    const { rows } = await db.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM pg_trigger WHERE tgrelid = 'public.spatial_ref_sys'::regclass AND tgenabled = 'O'");
    assert.equal(rows[0]!.n, 1);
  });

  await check("nadie que entre por la API escribe, aunque tenga el permiso de tabla", async () => {
    for (const papel of ["anon", "authenticated", "service_role"]) {
      const { rows } = await db.query<{ puede: boolean }>(
        `SELECT has_table_privilege('${papel}', 'public.spatial_ref_sys', 'INSERT, UPDATE, DELETE, TRUNCATE') AS puede`);
      assert.equal(rows[0]!.puede, true);
      for (const [nombre, sql] of Object.entries(ESCRITURAS)) {
        assert.equal(await como(db, papel, sql), "42501", `${papel} ${nombre}`);
      }
    }
    assert.equal(await cuantas(db), 2);
  });

  await check("leer sigue igual", async () => {
    for (const papel of ["anon", "authenticated", "service_role"]) {
      assert.equal(await como(db, papel, "SELECT proj4text FROM public.spatial_ref_sys WHERE srid = 4326"), "pasa");
    }
  });

  await check("la base si escribe: la reparacion de cada hora y la extension", async () => {
    await db.exec("BEGIN; DELETE FROM public.spatial_ref_sys WHERE srid = 4326");
    const { rows } = await db.query<{ n: number }>("SELECT vicino_guard.restore_spatial_ref_sys() AS n");
    assert.equal(rows[0]!.n, 1);
    assert.equal(await cuantas(db), 2);
    await db.exec("ROLLBACK");
    for (const [nombre, sql] of Object.entries(ESCRITURAS)) {
      assert.equal(await como(db, "supabase_admin", sql), "pasa", nombre);
    }
  });

  await check("el regreso lo deja sin efecto, y aplicar de nuevo lo activa", async () => {
    await db.exec(`INSERT INTO supabase_migrations.schema_migrations VALUES ('20261227001200', 'coordenadas_solo_lectura');
      GRANT USAGE ON SCHEMA supabase_migrations TO aplica; GRANT ALL ON supabase_migrations.schema_migrations TO aplica;`);
    for (let vez = 0; vez < 2; vez += 1) {
      await db.exec("SET ROLE aplica");
      await db.exec(regreso);
      await db.exec("RESET ROLE");
    }
    assert.equal(await como(db, "anon", ESCRITURAS.cambia), "pasa");
    const { rows } = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM supabase_migrations.schema_migrations");
    assert.equal(rows[0]!.n, 0);
    await aplicar(db);
    assert.equal(await como(db, "anon", ESCRITURAS.cambia), "42501");
  });

  await db.close();
  console.log(`OK: ${hechas} pruebas`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
