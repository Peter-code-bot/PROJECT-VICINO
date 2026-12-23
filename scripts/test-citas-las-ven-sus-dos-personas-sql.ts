// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261227001000_citas_las_ven_sus_dos_personas: una base levantada solo con las
// migraciones queda con la misma regla de lectura de citas que produccion. La tabla y las reglas de
// antes salen de la migracion que las creo, no de una copia. Todo se lee con SET ROLE.
//
//   pnpm exec tsx scripts/test-citas-las-ven-sus-dos-personas-sql.ts
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const root = fileURLToPath(new URL("../", import.meta.url));
const leer = async (archivo: string) => (await readFile(path.join(root, archivo), "utf8")).replace(/\r\n/g, "\n");

const NOMBRE = "20261227001000_citas_las_ven_sus_dos_personas";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [VENDE, ANA, OTRA, ADMIN, MODERA] = [1, 2, 3, 4, 5].map(id) as [string, string, string, string, string];
const SERVICIO = id(11);

async function abrirBase({ comoProduccion }: { comoProduccion: boolean }) {
  const db = new PGlite();
  const citas = await leer("supabase/migrations/20260412000001_appointments.sql");
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    CREATE SCHEMA auth; CREATE SCHEMA supabase_migrations;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY, name text);
    CREATE TYPE public.app_role AS ENUM ('admin', 'moderator', 'user');
    CREATE TABLE public.profiles (id uuid PRIMARY KEY);
    CREATE TABLE public.products_services (id uuid PRIMARY KEY, creador_id uuid NOT NULL);
    CREATE TABLE public.papeles (user_id uuid, role public.app_role);
    CREATE FUNCTION public.has_role(_user_id uuid, _role public.app_role) RETURNS boolean
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS
      $$ SELECT EXISTS (SELECT 1 FROM public.papeles p WHERE p.user_id = _user_id AND p.role = _role) $$;`);
  await db.exec(citas);
  await db.exec(`
    INSERT INTO public.profiles (id) VALUES ('${VENDE}'), ('${ANA}'), ('${OTRA}'), ('${ADMIN}'), ('${MODERA}');
    INSERT INTO public.papeles VALUES ('${ADMIN}', 'admin'), ('${MODERA}', 'moderator');
    INSERT INTO public.products_services VALUES ('${SERVICIO}', '${VENDE}');
    INSERT INTO appointments (product_id, buyer_id, seller_id, appointment_date, appointment_start, appointment_end)
      VALUES ('${SERVICIO}', '${ANA}', '${VENDE}', '2026-12-30', '16:00', '17:00');`);
  if (comoProduccion) {
    // Asi esta en produccion, leido el 23 de diciembre de 2026.
    await db.exec(`
      DROP POLICY "Anyone can view appointments" ON public.appointments;
      CREATE POLICY "Participants view appointments" ON public.appointments FOR SELECT TO authenticated
        USING (((SELECT auth.uid()) = buyer_id) OR ((SELECT auth.uid()) = seller_id)
               OR public.has_role((SELECT auth.uid()), 'admin'::public.app_role));`);
  }
  return db;
}

/** Cuantas citas lee cada quien. Sin persona, entra como quien no tiene cuenta. */
async function lee(db: PGlite, persona: string | null): Promise<number> {
  await db.exec(`SET ROLE ${persona ? "authenticated" : "anon"};
    SELECT set_config('request.jwt.claim.sub', '${persona ?? ""}', false)`);
  try {
    const { rows } = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM public.appointments");
    return rows[0]!.n;
  } finally {
    await db.exec("RESET ROLE");
  }
}
const leenTodas = async (db: PGlite) => ({
  quienVende: await lee(db, VENDE), quienCompra: await lee(db, ANA), administracion: await lee(db, ADMIN),
  otraPersona: await lee(db, OTRA), moderacion: await lee(db, MODERA), sinCuenta: await lee(db, null),
});
const reglas = async (db: PGlite) =>
  (await db.query("SELECT policyname, cmd, roles::text, qual, with_check FROM pg_policies WHERE tablename = 'appointments' ORDER BY 1")).rows;

const SOLO_LAS_SUYAS = { quienVende: 1, quienCompra: 1, administracion: 1, otraPersona: 0, moderacion: 0, sinCuenta: 0 };

let checks = 0;
async function check(nombre: string, fn: () => Promise<void>) {
  await fn();
  checks++;
  console.log(`PASS ${nombre}`);
}

async function main() {
  const migracion = await leer(`supabase/migrations/${NOMBRE}.sql`);
  const reversion = await leer(`docs/rollback/${NOMBRE}_rollback.sql`);

  await check("una base nueva queda como produccion: cada cita, solo sus dos personas y administracion", async () => {
    const db = await abrirBase({ comoProduccion: false });
    await db.exec(`BEGIN; ${migracion} COMMIT;`);
    assert.deepEqual(await leenTodas(db), SOLO_LAS_SUYAS);
    const produccion = await abrirBase({ comoProduccion: true });
    assert.deepEqual(await reglas(db), await reglas(produccion));
    await db.close();
    await produccion.close();
  });

  await check("en produccion no cambia nada, y se puede correr dos veces", async () => {
    const db = await abrirBase({ comoProduccion: true });
    const antes = await reglas(db);
    await db.exec(`BEGIN; ${migracion} COMMIT; BEGIN; ${migracion} COMMIT;`);
    assert.deepEqual(await reglas(db), antes);
    assert.deepEqual(await leenTodas(db), SOLO_LAS_SUYAS);
    await db.close();
  });

  await check("una regla con el mismo nombre y otro contenido termina siendo esta", async () => {
    const db = await abrirBase({ comoProduccion: true });
    const esperadas = await reglas(db);
    await db.exec(`ALTER POLICY "Participants view appointments" ON public.appointments TO public USING (true)`);
    assert.equal((await leenTodas(db)).sinCuenta, 1);
    await db.exec(`BEGIN; ${migracion} COMMIT;`);
    assert.deepEqual(await reglas(db), esperadas);
    assert.deepEqual(await leenTodas(db), SOLO_LAS_SUYAS);
    await db.close();
  });

  await check("con otra regla de lectura que no conoce, se detiene sin cambiar nada", async () => {
    const db = await abrirBase({ comoProduccion: false });
    await db.exec(`CREATE POLICY otra ON public.appointments FOR ALL TO authenticated USING (true)`);
    const antes = await reglas(db);
    await assert.rejects(db.exec(`BEGIN; ${migracion} COMMIT;`), /otra regla de lectura/);
    await db.exec("ROLLBACK");
    assert.deepEqual(await reglas(db), antes);
    await db.close();
  });

  await check("la reversion quita el renglon y deja la regla", async () => {
    const db = await abrirBase({ comoProduccion: true });
    await db.exec(`BEGIN; ${migracion} COMMIT;
      INSERT INTO supabase_migrations.schema_migrations VALUES ('20261226000100', 'otra'), ('20261227001000', 'esta');`);
    await db.exec(reversion);
    await db.exec(reversion);
    assert.deepEqual(await leenTodas(db), SOLO_LAS_SUYAS);
    const { rows } = await db.query("SELECT version FROM supabase_migrations.schema_migrations");
    assert.deepEqual(rows, [{ version: "20261226000100" }]);
    await db.close();
  });

  console.log(`OK: ${checks} pruebas`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
