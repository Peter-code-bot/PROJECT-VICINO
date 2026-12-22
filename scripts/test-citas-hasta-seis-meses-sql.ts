// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261223235000_citas_hasta_seis_meses: desde la app, una cita se agenda de hoy a 180 dias
// en fecha de Puebla, y la regla se suma a la que ya habia. La tabla y esa regla salen de las
// migraciones que las crearon, no de una copia. Todo entra con SET ROLE authenticated.
//
//   pnpm exec tsx scripts/test-citas-hasta-seis-meses-sql.ts
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const root = fileURLToPath(new URL("../", import.meta.url));
const leer = async (archivo: string) => (await readFile(path.join(root, archivo), "utf8")).replace(/\r\n/g, "\n");

const NOMBRE = "20261223235000_citas_hasta_seis_meses";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [VENDE, ANA, CORTE, EN_PAUSA] = [1, 2, 11, 12].map(id) as [string, string, string, string];

const tramo = (texto: string, desde: string, hasta: string) => {
  const i = texto.indexOf(desde);
  const j = texto.indexOf(hasta, i);
  assert.ok(i >= 0 && j >= 0, `no esta en la migracion: ${desde}`);
  return texto.slice(i, j + hasta.length);
};

async function abrirBase() {
  const db = new PGlite();
  const citas = await leer("supabase/migrations/20260412000001_appointments.sql");
  const constancia = await leer("supabase/migrations/20260826285000_constancia_objetos_creados_fuera_de_banda.sql");
  const suspension = await leer("supabase/migrations/20260912120000_suspension_impide_escribir.sql");
  await db.exec(`
    -- La base de produccion esta en UTC; PGlite toma el huso de quien la corre.
    SET TIME ZONE 'UTC';
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    CREATE SCHEMA auth; CREATE SCHEMA vicino_guard; CREATE SCHEMA prueba; CREATE SCHEMA supabase_migrations;
    GRANT USAGE ON SCHEMA auth, vicino_guard, prueba TO authenticated;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE FUNCTION prueba.ahora() RETURNS timestamptz LANGUAGE sql STABLE AS
      $$ SELECT current_setting('prueba.ahora')::timestamptz $$;
    CREATE FUNCTION vicino_guard.cuenta_suspendida() RETURNS boolean LANGUAGE sql STABLE AS
      $$ SELECT coalesce(current_setting('prueba.suspendida', true), '') = 'si' $$;
    CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY, name text);
    CREATE TYPE public.listing_status AS ENUM ('borrador', 'disponible', 'pausado', 'agotado', 'eliminado');
    CREATE TABLE public.profiles (id uuid PRIMARY KEY);
    CREATE TABLE public.products_services (
      id uuid PRIMARY KEY, creador_id uuid NOT NULL, allow_appointments boolean NOT NULL DEFAULT true,
      estatus public.listing_status DEFAULT 'disponible', is_hidden boolean NOT NULL DEFAULT false);`);
  await db.exec(tramo(citas, "CREATE TABLE IF NOT EXISTS appointments (", "\n);"));
  await db.exec(`
    ALTER TABLE public.appointments ENABLE ROW LEVEL SECURITY;
    CREATE POLICY lectura ON public.appointments FOR SELECT USING (auth.uid() IN (buyer_id, seller_id));
    CREATE POLICY cambio ON public.appointments FOR UPDATE USING (auth.uid() IN (buyer_id, seller_id));
    ${tramo(constancia, 'create policy "Buyers can book appointments"', "\n      );")}
    ${tramo(suspension, 'alter policy "Buyers can book appointments"', "\n  );")}
    INSERT INTO public.profiles (id) VALUES ('${VENDE}'), ('${ANA}');
    INSERT INTO public.products_services (id, creador_id, estatus)
      VALUES ('${CORTE}', '${VENDE}', 'disponible'), ('${EN_PAUSA}', '${VENDE}', 'pausado');`);
  await aLas(db, "2026-12-22 09:00");
  return db;
}

/** Pone el reloj en esa fecha y hora de Puebla, que es UTC-6 todo el año. */
const aLas = (db: PGlite, momento: string) => db.query("SELECT set_config('prueba.ahora', $1, false)", [`${momento}-06`]);

/** "si" o el codigo con que la base la rechaza. Cada intento encuentra libre el horario. */
async function agendar(db: PGlite, fecha: string, servicio = CORTE): Promise<string> {
  await db.exec(`DELETE FROM appointments WHERE product_id = '${servicio}';
    SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${ANA}', false)`);
  try {
    await db.query(
      `INSERT INTO appointments (product_id, buyer_id, seller_id, appointment_date, appointment_start, appointment_end)
       VALUES ($1, $2, $3, $4, '16:00', '17:00') RETURNING id`, [servicio, ANA, VENDE, fecha]);
    return "si";
  } catch (error) {
    return (error as { code?: string }).code ?? String(error);
  } finally {
    await db.exec("RESET ROLE");
  }
}
const agendarVarias = async (db: PGlite, fechas: string[]) => {
  const respuestas: string[] = [];
  for (const fecha of fechas) respuestas.push(await agendar(db, fecha));
  return respuestas;
};

let checks = 0;
async function check(nombre: string, fn: () => Promise<void>) {
  await fn();
  checks++;
  console.log(`PASS ${nombre}`);
}

async function main() {
  const migracion = await leer(`supabase/migrations/${NOMBRE}.sql`);
  const reversion = await leer(`docs/rollback/${NOMBRE}_rollback.sql`);
  assert.equal(migracion.split("now()").length - 1, 2, "la migracion mira el reloj dos veces");
  const conReloj = migracion.replaceAll("now()", "prueba.ahora()");
  const db = await abrirBase();
  await db.exec(`BEGIN; ${conReloj} COMMIT;
    INSERT INTO supabase_migrations.schema_migrations VALUES ('20261223234500', 'otra'), ('20261223235000', 'esta');`);

  await check("se agenda de hoy a 180 dias, y uno mas por la madrugada del ultimo", async () => {
    // El 22 de diciembre mas 180 dias es el 20 de junio.
    assert.deepEqual(
      await agendarVarias(db, ["2026-12-21", "2026-12-22", "2026-12-23", "2027-06-20", "2027-06-21", "2027-06-22", "2099-01-01"]),
      ["42501", "si", "si", "si", "si", "42501", "42501"]);
  });

  await check("el dia es el de Puebla: a las 23:59, en UTC ya es otro", async () => {
    await aLas(db, "2026-12-22 23:59");
    assert.deepEqual(await agendarVarias(db, ["2026-12-21", "2026-12-22", "2027-06-21", "2027-06-22"]), ["42501", "si", "si", "42501"]);
    await aLas(db, "2026-12-23 00:00");
    assert.deepEqual(await agendarVarias(db, ["2026-12-22", "2026-12-23", "2027-06-22", "2027-06-23"]), ["42501", "si", "si", "42501"]);
    await aLas(db, "2026-12-22 09:00");
  });

  await check("la hoja ofrece un dia menos que la base", async () => {
    const hoja = await leer("apps/web/components/product/appointment-scheduler.tsx");
    const enLaHoja = Number(hoja.match(/const DIAS_PARA_AGENDAR = (\d+);/)?.[1]);
    const enLaBase = Number(migracion.match(/::date \+ (\d+)/)?.[1]);
    assert.equal(enLaHoja, enLaBase - 1);
  });

  await check("lo que ya se pedia para agendar se sigue pidiendo", async () => {
    assert.equal(await agendar(db, "2026-12-23", EN_PAUSA), "42501");
    await db.exec("SELECT set_config('prueba.suspendida', 'si', false)");
    assert.equal(await agendar(db, "2026-12-23"), "42501");
    await db.exec("SELECT set_config('prueba.suspendida', '', false)");
    assert.equal(await agendar(db, "2026-12-23"), "si");
  });

  await check("una cita de otra fecha se sigue leyendo y cancelando", async () => {
    // Asi entraria una de antes de esta regla.
    await db.exec(`INSERT INTO appointments (id, product_id, buyer_id, seller_id, appointment_date, appointment_start, appointment_end)
      VALUES ('${id(21)}', '${CORTE}', '${ANA}', '${VENDE}', '2028-01-01', '16:00', '17:00')`);
    await db.exec(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${ANA}', false)`);
    const { rows } = await db.query("UPDATE appointments SET status = 'cancelled' WHERE id = $1 RETURNING status", [id(21)]);
    await db.exec("RESET ROLE");
    assert.deepEqual(rows, [{ status: "cancelled" }]);
  });

  await check("la reversion la quita y deja la otra; se puede correr dos veces", async () => {
    await db.exec(reversion);
    await db.exec(reversion);
    assert.deepEqual(await agendarVarias(db, ["2099-01-01", "2026-12-21"]), ["si", "si"]);
    assert.equal(await agendar(db, "2026-12-23", EN_PAUSA), "42501");
    const { rows } = await db.query("SELECT version FROM supabase_migrations.schema_migrations");
    assert.deepEqual(rows, [{ version: "20261223234500" }]);
  });

  await db.close();
  console.log(`OK: ${checks} pruebas`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
