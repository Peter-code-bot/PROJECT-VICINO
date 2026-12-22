// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261223200000_citas_con_publicacion_en_pausa: con la publicacion en pausa, las
// dos personas de una cita siguen leyendo que es y donde, y nadie lee nada mas.
//
// La tabla de citas, la regla que esconde una publicacion y la de los bloqueos salen de las
// migraciones que las crearon, no de una copia. Todo se pide con SET ROLE authenticated, como
// desde la app.
//
//   pnpm exec tsx scripts/test-citas-con-publicacion-en-pausa-sql.ts
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const root = fileURLToPath(new URL("../", import.meta.url));
const leer = async (archivo: string) => (await readFile(path.join(root, archivo), "utf8")).replace(/\r\n/g, "\n");

const NOMBRE = "20261223200000_citas_con_publicacion_en_pausa";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const VENDE = id(1);
const ANA = id(2);
const BETO = id(3);
const CORTE = id(11);
/** Las dos son del mismo servicio: la de Ana, el 22 de diciembre de 16:00 a 17:00. */
const DE_ANA = id(21);
const DE_BETO = id(22);

const tramo = (texto: string, desde: string, hasta: string) => {
  const i = texto.indexOf(desde);
  const j = texto.indexOf(hasta, i);
  assert.ok(i >= 0 && j >= 0, `no esta en la migracion: ${desde}`);
  return texto.slice(i, j + hasta.length);
};

async function abrirBase() {
  const db = new PGlite();
  const citas = await leer("supabase/migrations/20260412000001_appointments.sql");
  const moderacion = await leer("supabase/migrations/20260429120001_moderation_rls.sql");
  const bloqueos = await leer("supabase/migrations/20260912100000_bloqueo_bidireccional_desde_helper.sql");
  const suspendidos = await leer("supabase/migrations/20260913130000_catalogo_coordenada_exacta_y_vendedor_suspendido.sql");
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    -- Lo que Supabase da por defecto a lo que se crea en public.
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
    CREATE SCHEMA auth; CREATE SCHEMA vicino_guard; CREATE SCHEMA prueba;
    GRANT USAGE ON SCHEMA auth, vicino_guard TO anon, authenticated, service_role;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE FUNCTION prueba.ahora() RETURNS timestamptz LANGUAGE sql STABLE AS
      $$ SELECT current_setting('prueba.ahora')::timestamptz $$;
    CREATE TYPE public.app_role AS ENUM ('user', 'moderator', 'admin');
    CREATE FUNCTION public.has_role(uuid, public.app_role) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
    CREATE TYPE public.listing_status AS ENUM ('borrador', 'disponible', 'pausado', 'agotado', 'eliminado');
    CREATE TABLE public.profiles (id uuid PRIMARY KEY, is_hidden boolean NOT NULL DEFAULT false);
    CREATE TABLE public.user_blocks (blocker_id uuid NOT NULL, blocked_id uuid NOT NULL);
    CREATE TABLE public.products_services (
      id uuid PRIMARY KEY, creador_id uuid NOT NULL, titulo text NOT NULL, ubicacion text,
      estatus public.listing_status DEFAULT 'disponible', is_hidden boolean NOT NULL DEFAULT false);
    ALTER TABLE public.products_services ENABLE ROW LEVEL SECURITY;`);
  await db.exec(tramo(bloqueos, "create or replace function vicino_guard.bloqueados_conmigo()", "$function$;"));
  await db.exec(tramo(moderacion, 'CREATE POLICY "block_aware_products_select"', "\n  );"));
  await db.exec(tramo(suspendidos, 'ALTER POLICY "block_aware_products_select"', "\n  );"));
  await db.exec(tramo(citas, "CREATE TABLE IF NOT EXISTS appointments (", "\n);"));
  await db.exec(`
    ALTER TABLE public.appointments ENABLE ROW LEVEL SECURITY;
    INSERT INTO public.profiles (id) VALUES ('${VENDE}'), ('${ANA}'), ('${BETO}');
    INSERT INTO public.products_services (id, creador_id, titulo, ubicacion)
      VALUES ('${CORTE}', '${VENDE}', 'Corte de prueba', 'Calle Inventada 000');
    INSERT INTO public.appointments (id, product_id, buyer_id, seller_id, appointment_date, appointment_start, appointment_end) VALUES
      ('${DE_ANA}', '${CORTE}', '${ANA}', '${VENDE}', '2026-12-22', '16:00', '17:00'),
      ('${DE_BETO}', '${CORTE}', '${BETO}', '${VENDE}', '2026-12-22', '23:30', '00:30');`);
  await aLas(db, "2026-12-22 09:00");
  return db;
}

/** Pone el reloj en esa fecha y hora de Puebla, que es UTC-6 todo el año. */
const aLas = (db: PGlite, momento: string) => db.query("SELECT set_config('prueba.ahora', $1, false)", [`${momento}-06`]);

async function como<T>(db: PGlite, quien: string | null, hacer: () => Promise<T>) {
  await db.exec(`SET ROLE ${quien ? "authenticated" : "anon"}; SELECT set_config('request.jwt.claim.sub', '${quien ?? ""}', false)`);
  try {
    return await hacer();
  } finally {
    await db.exec("RESET ROLE");
  }
}

interface Publicacion {
  cita_id: string;
  titulo: string;
  ubicacion: string | null;
}
const pedir = (db: PGlite, quien: string | null, citas: string[] | null = [DE_ANA]) =>
  como(db, quien, async () =>
    (await db.query<Publicacion>("SELECT * FROM publicaciones_de_mis_citas($1::uuid[]) ORDER BY cita_id", [citas && `{${citas.join()}}`])).rows);
/** Lo que la tabla le deja leer a esa persona. */
const enLaTabla = (db: PGlite, quien: string) =>
  como(db, quien, async () => (await db.query<{ titulo: string }>("SELECT titulo FROM products_services")).rows.map(({ titulo }) => titulo));

const estatus = (db: PGlite, nuevo: string) => db.query("UPDATE products_services SET estatus = $1::listing_status", [nuevo]);
const estado = (db: PGlite, nuevo: string | null) => db.query("UPDATE appointments SET status = $1 WHERE id = $2", [nuevo, DE_ANA]);

const COMPLETA = { cita_id: DE_ANA, titulo: "Corte de prueba", ubicacion: "Calle Inventada 000" };
const SOLO_TITULO = { ...COMPLETA, ubicacion: null };
const SIN_PERMISO = (error: { code?: string }) => error.code === "42501";

let checks = 0;
async function check(nombre: string, fn: () => Promise<void>) {
  await fn();
  checks++;
  console.log(`PASS ${nombre}`);
}

async function main() {
  const migracion = await leer(`supabase/migrations/${NOMBRE}.sql`);
  const reversion = await leer(`docs/rollback/${NOMBRE}_rollback.sql`);
  // La misma migracion, con el reloj de la prueba en lugar del de la base.
  assert.equal(migracion.split("now()").length - 1, 1, "la migracion mira el reloj una sola vez");
  const conReloj = migracion.replace("now()", "prueba.ahora()");

  const db = await abrirBase();
  await check("con la publicacion en pausa, la tabla ya no le da ni el titulo a quien agendo", async () => {
    assert.deepEqual(await enLaTabla(db, ANA), ["Corte de prueba"]);
    await estatus(db, "pausado");
    assert.deepEqual(await enLaTabla(db, ANA), []);
    assert.deepEqual(await enLaTabla(db, VENDE), ["Corte de prueba"]);
  });

  await check("se aplica tal como esta escrita, y otra vez sobre si misma", async () => {
    await db.exec(migracion);
    await db.exec(migracion);
    // Con el reloj de verdad: la cita, mañana.
    await db.query("UPDATE appointments SET appointment_date = current_date + 1 WHERE id = $1", [DE_ANA]);
    assert.deepEqual(await pedir(db, ANA), [COMPLETA]);
    await db.query("UPDATE appointments SET appointment_date = '2026-12-22' WHERE id = $1", [DE_ANA]);
    await db.exec(conReloj);
  });

  await check("en pausa, agotada o eliminada, las dos personas de la cita leen que es y donde", async () => {
    for (const nuevo of ["pausado", "agotado", "eliminado", "disponible"]) {
      await estatus(db, nuevo);
      assert.deepEqual(await pedir(db, ANA), [COMPLETA], nuevo);
      assert.deepEqual(await pedir(db, VENDE), [COMPLETA], nuevo);
    }
    await estatus(db, "pausado");
  });

  await check("cada quien lee solo sus citas, y solo las que pide", async () => {
    assert.deepEqual(await pedir(db, BETO), []);
    assert.deepEqual((await pedir(db, BETO, [DE_ANA, DE_BETO])).map(({ cita_id }) => cita_id), [DE_BETO]);
    assert.deepEqual((await pedir(db, VENDE, [DE_ANA, DE_BETO])).map(({ cita_id }) => cita_id), [DE_ANA, DE_BETO]);
    assert.deepEqual(await pedir(db, ANA, []), []);
    assert.deepEqual(await pedir(db, ANA, null), []);
    await assert.rejects(pedir(db, null), SIN_PERMISO);
  });

  await check("lo que la app esconde por otro motivo sigue escondido", async () => {
    const casos: [string, string, string][] = [
      ["en borrador", "UPDATE products_services SET estatus = 'borrador'", "UPDATE products_services SET estatus = 'pausado'"],
      ["oculta por moderacion", "UPDATE products_services SET is_hidden = true", "UPDATE products_services SET is_hidden = false"],
      ["de una cuenta suspendida", `UPDATE profiles SET is_hidden = true WHERE id = '${VENDE}'`, "UPDATE profiles SET is_hidden = false"],
      ["quien agendo bloqueo a quien vende", `INSERT INTO user_blocks VALUES ('${ANA}', '${VENDE}')`, "DELETE FROM user_blocks"],
      ["quien vende bloqueo a quien agendo", `INSERT INTO user_blocks VALUES ('${VENDE}', '${ANA}')`, "DELETE FROM user_blocks"],
    ];
    for (const [caso, poner, quitar] of casos) {
      await db.exec(poner);
      assert.deepEqual(await pedir(db, ANA), [], caso);
      await db.exec(quitar);
      assert.deepEqual(await pedir(db, ANA), [COMPLETA], caso);
    }
    // Un bloqueo entre otras dos personas no tiene que ver.
    await db.exec(`INSERT INTO user_blocks VALUES ('${VENDE}', '${BETO}')`);
    assert.deepEqual(await pedir(db, ANA), [COMPLETA]);
    await db.exec("DELETE FROM user_blocks");
  });

  await check("la direccion sale desde 30 dias antes y hasta que la cita termina, en hora de Puebla", async () => {
    const direccion = async (momento: string, quien = ANA, cita = DE_ANA) => {
      await aLas(db, momento);
      const [fila] = await pedir(db, quien, [cita]);
      assert.equal(fila?.titulo, "Corte de prueba", momento);
      return fila.ubicacion;
    };
    for (const momento of ["2026-11-22 17:00", "2026-12-01 09:00", "2026-12-22 16:59", "2026-12-22 17:00:59"]) {
      assert.equal(await direccion(momento), COMPLETA.ubicacion, momento);
    }
    for (const momento of ["2026-01-01 09:00", "2026-11-22 16:59", "2026-12-22 17:01", "2026-12-22 23:59", "2027-01-05 10:00"]) {
      assert.equal(await direccion(momento), null, momento);
    }
    // La de 23:30 a 00:30 termina al dia siguiente.
    assert.equal(await direccion("2026-12-23 00:30", BETO, DE_BETO), COMPLETA.ubicacion);
    assert.equal(await direccion("2026-12-23 00:31", BETO, DE_BETO), null);
    await aLas(db, "2026-12-22 09:00");
  });

  await check("cancelada, completada o sin estado, solo sale el titulo", async () => {
    for (const nuevo of ["cancelled", "completed", null]) {
      await estado(db, nuevo);
      assert.deepEqual(await pedir(db, ANA), [SOLO_TITULO], String(nuevo));
    }
    await estado(db, "confirmed");
    assert.deepEqual(await pedir(db, ANA), [COMPLETA]);
  });

  await check("la tabla sigue cerrada, y de la publicacion no sale nada mas", async () => {
    assert.deepEqual(await enLaTabla(db, ANA), []);
    const { fields } = await db.query("SELECT * FROM publicaciones_de_mis_citas('{}')");
    assert.deepEqual(fields.map(({ name }) => name), ["cita_id", "titulo", "ubicacion"]);
  });

  await check("la reversion quita la funcion y deja lo demas", async () => {
    await db.exec("CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY, name text)");
    await db.exec("INSERT INTO supabase_migrations.schema_migrations VALUES ('20261223200000', 'citas_con_publicacion_en_pausa'), ('1', 'otra')");
    await db.exec(reversion);
    await db.exec(reversion);
    assert.equal((await db.query("SELECT 1 FROM pg_proc WHERE proname = 'publicaciones_de_mis_citas'")).rows.length, 0);
    assert.deepEqual((await db.query("SELECT version FROM supabase_migrations.schema_migrations")).rows, [{ version: "1" }]);
    assert.equal((await db.query("SELECT 1 FROM appointments")).rows.length, 2);
    await db.exec(migracion);
  });

  console.log(`\n${checks} comprobaciones de ${NOMBRE} en verde.`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
