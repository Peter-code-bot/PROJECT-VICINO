// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261231003900_aviso_al_quitar_un_servicio_con_citas: al quitar una publicacion, cada persona con una
// cita por venir lee en su campana que su cita sigue en pie, y la cita no cambia.
//
// Las tablas de citas y de avisos salen de las migraciones que las crearon, no de una copia. La
// publicacion se quita con SET ROLE authenticated, como desde la app.
//
//   pnpm exec tsx scripts/test-aviso-al-quitar-un-servicio-sql.ts
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const root = fileURLToPath(new URL("../", import.meta.url));
const leer = async (archivo: string) => (await readFile(path.join(root, archivo), "utf8")).replace(/\r\n/g, "\n");

const NOMBRE = "20261231003900_aviso_al_quitar_un_servicio_con_citas";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [VENDE, ANA, BETO] = [id(1), id(2), id(3)];
const [CORTE, TINTE] = [id(11), id(12)];

const tramo = (texto: string, desde: string, hasta: string) => {
  const i = texto.indexOf(desde);
  const j = texto.indexOf(hasta, i);
  assert.ok(i >= 0 && j >= 0, `no esta en la migracion: ${desde}`);
  return texto.slice(i, j + hasta.length);
};

async function abrirBase() {
  const db = new PGlite();
  const citas = await leer("supabase/migrations/20260412000001_appointments.sql");
  const avisos = await leer("supabase/migrations/20260320000014_notifications.sql");
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    -- Lo que Supabase da por defecto a lo que se crea en public.
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
    CREATE SCHEMA auth; CREATE SCHEMA prueba;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE FUNCTION prueba.ahora() RETURNS timestamptz LANGUAGE sql STABLE AS
      $$ SELECT current_setting('prueba.ahora')::timestamptz $$;
    CREATE TYPE public.listing_status AS ENUM ('borrador', 'disponible', 'pausado', 'agotado', 'eliminado');
    CREATE TABLE public.profiles (id uuid PRIMARY KEY);
    CREATE TABLE public.products_services (
      id uuid PRIMARY KEY, creador_id uuid NOT NULL, titulo text NOT NULL,
      estatus public.listing_status DEFAULT 'disponible', is_hidden boolean NOT NULL DEFAULT false);
    ALTER TABLE public.products_services ENABLE ROW LEVEL SECURITY;
    CREATE POLICY "las suyas" ON public.products_services TO authenticated USING (auth.uid() = creador_id);`);
  await db.exec(tramo(citas, "CREATE TABLE IF NOT EXISTS appointments (", "\n);"));
  await db.exec(tramo(avisos, "CREATE TABLE notifications (", "\n);"));
  await db.exec(tramo(avisos, "ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;", "USING (auth.uid() = user_id);"));
  await db.exec(`
    ALTER TABLE public.appointments ENABLE ROW LEVEL SECURITY;
    INSERT INTO public.profiles VALUES ('${VENDE}'), ('${ANA}'), ('${BETO}');
    INSERT INTO public.products_services (id, creador_id, titulo) VALUES
      ('${CORTE}', '${VENDE}', 'Corte de prueba'), ('${TINTE}', '${VENDE}', 'Tinte de prueba');
    CREATE SCHEMA supabase_migrations;
    CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY);
    INSERT INTO supabase_migrations.schema_migrations VALUES ('1');`);
  await aLas(db, "2026-12-22 09:00");
  return db;
}

/** Pone el reloj en esa fecha y hora de Puebla, que es UTC-6 todo el año. */
const aLas = (db: PGlite, momento: string) => db.query("SELECT set_config('prueba.ahora', $1, false)", [`${momento}-06`]);

async function como<T>(db: PGlite, quien: string, hacer: () => Promise<T>) {
  await db.exec(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${quien}', false)`);
  try {
    return await hacer();
  } finally {
    await db.exec("RESET ROLE");
  }
}

let siguiente = 100;
async function cita(db: PGlite, quien: string, dia: string, hora: string, { que = CORTE, status = "confirmed" } = {}) {
  const nueva = id(siguiente++);
  await db.query(
    `INSERT INTO appointments (id, product_id, buyer_id, seller_id, appointment_date, appointment_start, appointment_end, status)
     VALUES ($1, $2, $3, $4, $5, $6::time, $6::time + interval '1 hour', $7)`, [nueva, que, quien, VENDE, dia, hora, status]);
  return nueva;
}

/** Con la sesion de quien vende, como la app. Devuelve cuantas cambio. */
const cambiar = (db: PGlite, estatus: string, { que = CORTE, quien = VENDE } = {}) =>
  como(db, quien, async () =>
    (await db.query("UPDATE products_services SET estatus = $1::listing_status WHERE id = $2", [estatus, que])).affectedRows);

interface Aviso {
  tipo: string;
  titulo: string;
  mensaje: string;
  data: Record<string, string>;
}
/** Los que esa persona lee en su campana, con su sesion. */
const campana = (db: PGlite, quien: string) =>
  como(db, quien, async () => (await db.query<Aviso>("SELECT tipo, titulo, mensaje, data FROM notifications ORDER BY data->>'appointment_id'")).rows);
const cuantos = async (db: PGlite) => (await db.query("SELECT 1 FROM notifications")).rows.length;

/** Vuelve a empezar: la publicacion a la vista, sin citas ni avisos. */
const limpiar = (db: PGlite) =>
  db.exec("UPDATE products_services SET estatus = 'disponible', is_hidden = false; DELETE FROM appointments; DELETE FROM notifications");

let checks = 0;
async function check(nombre: string, fn: () => Promise<void>) {
  await fn();
  checks++;
  console.log(`PASS ${nombre}`);
}

async function main() {
  const migracion = await leer(`supabase/migrations/${NOMBRE}.sql`);
  const reversion = await leer(`docs/rollback/${NOMBRE}_rollback.sql`);
  const db = await abrirBase();

  await check("se aplica tal como esta escrita, y otra vez sobre si misma", async () => {
    await db.exec(`BEGIN; ${migracion} COMMIT;`);
    await db.exec(`BEGIN; ${migracion} COMMIT;`);
    // Con el reloj de verdad: una cita dentro de dos dias y otra de hace dos.
    const { rows } = await db.query<{ manana: string; ayer: string }>("SELECT (current_date + 2)::text AS manana, (current_date - 2)::text AS ayer");
    const suya = await cita(db, ANA, rows[0]!.manana, "16:00");
    await cita(db, BETO, rows[0]!.ayer, "16:00");
    await cambiar(db, "eliminado");
    assert.deepEqual((await campana(db, ANA)).map(({ data }) => data.appointment_id), [suya]);
    assert.deepEqual(await campana(db, BETO), []);
  });

  // La misma funcion, con el reloj de la prueba en lugar del de la base.
  assert.equal(migracion.split("now()").length - 1, 1, "la migracion mira el reloj una sola vez");
  await db.exec(tramo(migracion, "CREATE OR REPLACE FUNCTION", "$fn$;").replace("now()", "prueba.ahora()"));

  await check("a cada persona le dice cual de sus citas y que sigue en pie; a quien vende, nada", async () => {
    await limpiar(db);
    const [deAna, deBeto, otraDeBeto] = [
      await cita(db, ANA, "2026-12-30", "16:00"), await cita(db, BETO, "2026-12-31", "09:30"), await cita(db, BETO, "2027-01-02", "12:00"),
    ];
    assert.equal(await cambiar(db, "eliminado"), 1);
    assert.deepEqual(await campana(db, ANA), [{
      tipo: "cita_agendada",
      titulo: "Quitaron la publicación de tu cita",
      mensaje: '"Corte de prueba" ya no está publicado, pero tu cita del 30/12 a las 04:00 PM sigue en pie. Si ya no te sirve, cancélala desde aquí.',
      data: { appointment_id: deAna, appointment_date: "2026-12-30", appointment_start: "16:00:00" },
    }]);
    assert.deepEqual((await campana(db, BETO)).map(({ data }) => data.appointment_id), [deBeto, otraDeBeto]);
    assert.deepEqual(await campana(db, VENDE), []);
    const { rows } = await db.query<{ status: string }>("SELECT DISTINCT status FROM appointments");
    assert.deepEqual(rows, [{ status: "confirmed" }], "la cita sigue en pie, como dice el aviso");
  });

  await check("solo las confirmadas que no han empezado, en hora de Puebla", async () => {
    await limpiar(db);
    // Las 20:00 de Puebla ya son del dia siguiente en UTC.
    await aLas(db, "2026-12-22 20:00");
    await cita(db, ANA, "2026-12-22", "19:00");
    await cita(db, ANA, "2026-12-22", "20:00");
    await cita(db, ANA, "2026-12-24", "10:00", { status: "cancelled" });
    await cita(db, ANA, "2026-12-24", "11:00", { status: "completed" });
    await cita(db, ANA, "2026-12-24", "12:00", { que: TINTE });
    const porVenir = [await cita(db, ANA, "2026-12-22", "20:30"), await cita(db, ANA, "2026-12-23", "08:00")];
    await cambiar(db, "eliminado");
    assert.deepEqual((await campana(db, ANA)).map(({ data }) => data.appointment_id), porVenir);
    await aLas(db, "2026-12-22 09:00");
  });

  await check("pausar, agotar o volver a mostrar no avisa, y quitarla dos veces avisa una", async () => {
    await limpiar(db);
    await cita(db, ANA, "2026-12-30", "16:00");
    for (const estatus of ["pausado", "agotado", "disponible"]) await cambiar(db, estatus);
    assert.equal(await cuantos(db), 0);
    await cambiar(db, "eliminado");
    await cambiar(db, "eliminado");
    assert.equal(await cuantos(db), 1);
  });

  await check("quien no la publico no la quita ni hace que se avise", async () => {
    await limpiar(db);
    await cita(db, ANA, "2026-12-30", "16:00");
    assert.equal(await cambiar(db, "eliminado", { quien: BETO }), 0);
    assert.equal(await cuantos(db), 0);
  });

  await check("de una publicacion oculta por moderacion no dice que era", async () => {
    await limpiar(db);
    await cita(db, ANA, "2026-12-30", "16:00");
    await db.exec("UPDATE products_services SET is_hidden = true");
    await cambiar(db, "eliminado");
    assert.equal((await campana(db, ANA))[0]?.mensaje,
      "Esa publicación ya no está, pero tu cita del 30/12 a las 04:00 PM sigue en pie. Si ya no te sirve, cancélala desde aquí.");
  });

  await check("si el aviso falla, la publicacion se quita igual", async () => {
    await limpiar(db);
    await cita(db, ANA, "2026-12-30", "16:00");
    await db.exec("ALTER TABLE notifications RENAME TO notifications_fuera");
    assert.equal(await cambiar(db, "eliminado"), 1);
    await db.exec("ALTER TABLE notifications_fuera RENAME TO notifications");
    assert.equal((await db.query("SELECT 1 FROM products_services WHERE estatus = 'eliminado'")).rows.length, 1);
  });

  await check("nadie llama a la funcion desde fuera", async () => {
    await assert.rejects(como(db, ANA, () => db.query("SELECT avisar_citas_de_publicacion_quitada()")), (e: { code?: string }) => e.code === "42501");
  });

  await check("si la funcion que esta es otra, ni se aplica ni se revierte", async () => {
    // Ahora mismo es la del reloj de la prueba.
    await assert.rejects(db.exec(`BEGIN; ${migracion} COMMIT;`), /no es la revisada/);
    await db.exec("ROLLBACK");
    await assert.rejects(db.exec(reversion), /no es la que dejó la migración/);
    await db.exec("ROLLBACK");
    await db.exec(tramo(migracion, "CREATE OR REPLACE FUNCTION", "$fn$;"));
  });

  await check("la reversion quita la funcion y el disparador, y deja citas y avisos", async () => {
    await limpiar(db);
    await cita(db, ANA, "2026-12-30", "16:00");
    await db.exec("INSERT INTO supabase_migrations.schema_migrations VALUES ('20261231003900')");
    await db.exec(reversion);
    await db.exec(reversion);
    assert.equal(await cambiar(db, "eliminado"), 1);
    assert.equal(await cuantos(db), 0);
    assert.equal((await db.query("SELECT 1 FROM pg_proc WHERE proname = 'avisar_citas_de_publicacion_quitada'")).rows.length, 0);
    assert.deepEqual((await db.query("SELECT version FROM supabase_migrations.schema_migrations")).rows, [{ version: "1" }]);
    assert.equal((await db.query("SELECT 1 FROM appointments")).rows.length, 1);
    await db.exec(`BEGIN; ${migracion} COMMIT;`);
  });

  console.log(`\n${checks} comprobaciones de ${NOMBRE} en verde.`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
