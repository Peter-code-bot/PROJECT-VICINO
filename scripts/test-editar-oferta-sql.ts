// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261222210000_editar_oferta_como_ofertar: editar una oferta pide lo mismo que
// hacerla, y nadie ve ni oferta distinto que antes.
//
// Las politicas, los permisos y las funciones salen de las migraciones que las crearon, no
// de una copia. Todo entra con SET ROLE authenticated o anon, como desde la app.
//
//   pnpm exec tsx scripts/test-editar-oferta-sql.ts
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const root = fileURLToPath(new URL("../", import.meta.url));
const leer = async (archivo: string) => (await readFile(path.join(root, archivo), "utf8")).replace(/\r\n/g, "\n");
const deMigracion = (archivo: string) => leer(`supabase/migrations/${archivo}.sql`);

const NOMBRE = "20261222210000_editar_oferta_como_ofertar";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const PERSONAS = {
  duena: id(1),
  "sin bloqueo": id(2),
  "bloqueada por la duena": id(3),
  "bloqueo a la duena": id(4),
  "administrador con bloqueo": id(5),
  suspendida: id(6),
} as const;
type Persona = keyof typeof PERSONAS;
const DUENA = PERSONAS.duena;
const SILLA = id(101); // abierta, de la duena
const MESA = id(102); // abierta, de quien no tiene bloqueos
const CERRADA = id(103); // cerrada, de la duena

const tramo = (texto: string, desde: string, hasta: string) => {
  const i = texto.indexOf(desde);
  const j = texto.indexOf(hasta, i);
  assert.ok(i >= 0 && j >= 0, `no esta en la migracion: ${desde}`);
  return texto.slice(i, j + hasta.length);
};

async function abrirBase() {
  const db = new PGlite();
  const solicitudes = await deMigracion("20260710000001_purchase_requests");
  const perfiles = await deMigracion("20260320000002_profiles");
  const reportes = await deMigracion("20260429120000_moderation_reports");
  const moderacion = await deMigracion("20260429120001_moderation_rls");
  const columnas = await deMigracion("20260827130000_lo_que_el_cliente_no_deberia_ver_ni_escribir");
  const bloqueos = await deMigracion("20260912100000_bloqueo_bidireccional_desde_helper");
  const suspension = await deMigracion("20260912120000_suspension_impide_escribir");
  const internas = await deMigracion("20261102120000_cuentas_internas");
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    -- Lo que Supabase da por defecto a lo que se crea en public.
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
    CREATE SCHEMA auth; GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
    CREATE TABLE auth.users (id uuid PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE TYPE public.app_role AS ENUM ('admin', 'moderator', 'user');
    CREATE TABLE public.user_roles (user_id uuid, role public.app_role);
    CREATE TABLE public.profiles (id uuid PRIMARY KEY, is_hidden boolean NOT NULL DEFAULT false);
    ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
    CREATE TABLE public.products_services (id uuid PRIMARY KEY);
    CREATE TABLE public.categories (id uuid PRIMARY KEY);`);
  await db.exec(tramo(perfiles, "CREATE OR REPLACE FUNCTION has_role", "SECURITY DEFINER;"));
  await db.exec(tramo(reportes, "CREATE TABLE public.user_blocks (", "\n);"));
  await db.exec("ALTER TABLE public.user_blocks ENABLE ROW LEVEL SECURITY; CREATE POLICY propios ON public.user_blocks USING (auth.uid() = blocker_id);");
  await db.exec(tramo(moderacion, 'CREATE POLICY "block_aware_profiles_select"', "\n  );\n"));
  await db.exec(tramo(bloqueos, "create schema if not exists vicino_guard;", "vicino_guard.bloqueados_conmigo() to anon, authenticated;"));
  await db.exec(tramo(bloqueos, 'alter policy "block_aware_profiles_select"', "\n  );\n"));
  await db.exec(tramo(suspension, "create or replace function vicino_guard.cuenta_suspendida()", "$function$;"));
  await db.exec(tramo(suspension, "revoke all on function vicino_guard.cuenta_suspendida()", "cuenta_suspendida() to anon, authenticated;"));
  await db.exec(tramo(solicitudes, "DO $$ BEGIN\n  CREATE TYPE request_status", "END $$;"));
  await db.exec(tramo(solicitudes, "CREATE TABLE IF NOT EXISTS purchase_requests (", "\n);").replace("geography(POINT, 4326)", "point"));
  await db.exec(tramo(solicitudes, "CREATE TABLE IF NOT EXISTS purchase_request_categories (", "\n);"));
  await db.exec(tramo(solicitudes, "CREATE TABLE IF NOT EXISTS request_responses (", "\n);"));
  await db.exec(tramo(solicitudes, "ALTER TABLE purchase_requests ENABLE ROW LEVEL SECURITY;", "ON request_responses\n  FOR DELETE USING (seller_id = auth.uid());"));
  await db.exec(tramo(suspension, 'alter policy "purchase_requests_insert"', "-- 4. reviews"));
  await db.exec(tramo(columnas, "REVOKE INSERT, UPDATE, DELETE ON public.purchase_requests FROM anon;", "ON public.purchase_requests TO anon, authenticated;"));
  await db.exec(tramo(internas, "DROP POLICY IF EXISTS purchase_requests_select", "\n  );\n"));

  const quien = (p: Persona) => `'${PERSONAS[p]}'`;
  await db.exec(`
    INSERT INTO auth.users SELECT unnest(ARRAY['${Object.values(PERSONAS).join("','")}']::uuid[]);
    INSERT INTO public.profiles (id, is_hidden) SELECT id, id = ${quien("suspendida")} FROM auth.users;
    INSERT INTO public.user_roles VALUES (${quien("administrador con bloqueo")}, 'admin');
    INSERT INTO public.user_blocks (blocker_id, blocked_id) VALUES
      ('${DUENA}', ${quien("bloqueada por la duena")}), (${quien("bloqueo a la duena")}, '${DUENA}'),
      ('${DUENA}', ${quien("administrador con bloqueo")});
    INSERT INTO public.purchase_requests (id, buyer_id, title, status, expires_at) VALUES
      ('${SILLA}', '${DUENA}', 'Busco silla', 'open', now() + interval '3 days'),
      ('${MESA}', ${quien("sin bloqueo")}, 'Busco mesa', 'open', now() + interval '3 days'),
      ('${CERRADA}', '${DUENA}', 'Busco pan', 'closed', now() + interval '3 days');`);
  return db;
}

/** Corre algo como esa persona (o sin sesion) y lo deshace. Devuelve las filas o el codigo del rechazo. */
async function intentar(db: PGlite, persona: Persona | null, sql: string, antes = ""): Promise<number | string> {
  await db.exec("BEGIN");
  try {
    if (antes) await db.exec(antes);
    await db.exec(`SET LOCAL ROLE ${persona ? "authenticated" : "anon"};
      SELECT set_config('request.jwt.claim.sub', '${persona ? PERSONAS[persona] : ""}', true)`);
    return (await db.query(sql)).rows.length;
  } catch (error) {
    return String((error as { code?: string }).code);
  } finally {
    await db.exec("ROLLBACK");
  }
}

const TODAS = [...(Object.keys(PERSONAS) as Persona[]), null];
const oferta = (persona: Persona | null, solicitud: string) =>
  `INSERT INTO public.request_responses (request_id, seller_id, message_offer) VALUES ('${solicitud}', '${persona ? PERSONAS[persona] : id(2)}', 'de antes') RETURNING id`;
const ver = (db: PGlite, p: Persona | null, solicitud = SILLA) => intentar(db, p, `SELECT id FROM public.purchase_requests WHERE id = '${solicitud}'`);
const ofertar = (db: PGlite, p: Persona | null, solicitud = SILLA) => intentar(db, p, oferta(p, solicitud));
/** Cambia el texto de una oferta que ya tenia en esa solicitud. */
const reescribir = (db: PGlite, p: Persona, solicitud = SILLA) =>
  intentar(db, p, "UPDATE public.request_responses SET message_offer = 'nuevo' RETURNING id", oferta(p, solicitud));
/** Se lleva a otra solicitud una oferta que tenia en la mesa. */
const mover = (db: PGlite, p: Persona, solicitud = SILLA) =>
  intentar(db, p, `UPDATE public.request_responses SET request_id = '${solicitud}' RETURNING id`, oferta(p, MESA));

/** Lo que cada quien ve y puede ofertar, solicitud por solicitud. */
async function loDeSiempre(db: PGlite) {
  const filas: string[] = [];
  for (const p of TODAS)
    for (const s of [SILLA, MESA, CERRADA]) filas.push(`${p ?? "sin sesion"} ${s.slice(-3)}: ve ${await ver(db, p, s)}, oferta ${await ofertar(db, p, s)}`);
  return filas;
}

let checks = 0;
async function check(nombre: string, fn: () => Promise<void>) {
  await fn();
  checks++;
  console.log(`PASS ${nombre}`);
}

async function main() {
  const migracion = await deMigracion(NOMBRE);
  const reversion = await leer(`docs/rollback/${NOMBRE}_rollback.sql`);
  const db = await abrirBase();
  const conBloqueo = ["bloqueada por la duena", "bloqueo a la duena"] as const;
  const siempre = await loDeSiempre(db);

  await check("con un bloqueo, en cualquier sentido, ya no se ve la solicitud ni se oferta", async () => {
    for (const p of conBloqueo) assert.deepEqual([await ver(db, p), await ofertar(db, p)], [0, "42501"]);
    for (const p of ["sin bloqueo", "administrador con bloqueo"] as const) assert.deepEqual([await ver(db, p), await ofertar(db, p)], [1, 1]);
    assert.deepEqual([await ver(db, "duena"), await ofertar(db, "duena")], [1, "42501"]);
    assert.deepEqual([await ver(db, null), await ofertar(db, null)], [1, "42501"]);
  });

  await check("antes de la migracion, editar una oferta pedia menos que hacerla", async () => {
    for (const p of conBloqueo) assert.deepEqual([await reescribir(db, p), await mover(db, p)], [1, 1]);
    assert.equal(await mover(db, "sin bloqueo", CERRADA), 1);
  });

  await db.exec(migracion);
  await db.exec(migracion);

  await check("despues, aplicada dos veces, editar pide lo mismo que ofertar", async () => {
    for (const p of conBloqueo) assert.deepEqual([await reescribir(db, p), await mover(db, p)], ["42501", "42501"]);
    assert.equal(await mover(db, "sin bloqueo", CERRADA), "42501");
    assert.equal(await mover(db, "suspendida", SILLA), "42501");
  });

  await check("quien puede ofertar sigue pudiendo editar su oferta, y solo la suya", async () => {
    assert.equal(await reescribir(db, "sin bloqueo"), 1);
    assert.equal(await reescribir(db, "administrador con bloqueo"), 1);
    assert.equal(await intentar(db, "sin bloqueo", "UPDATE public.request_responses SET message_offer = 'x' RETURNING id", oferta("bloqueada por la duena", MESA)), 0);
  });

  await check("nadie ve ni oferta distinto que antes", async () => {
    assert.equal(siempre.length, 21);
    assert.deepEqual(await loDeSiempre(db), siempre);
  });

  await check("se detiene sin tocar nada si una regla no es la conocida o hay una de mas", async () => {
    await db.exec(reversion);
    for (const cambio of [
      "CREATE POLICY otra ON public.request_responses FOR UPDATE USING (true)",
      "CREATE POLICY otra ON public.purchase_requests FOR SELECT USING (true)",
      "ALTER POLICY block_aware_profiles_select ON public.profiles USING (true)",
      "ALTER POLICY request_responses_update ON public.request_responses WITH CHECK (true)",
    ]) {
      await db.exec(`BEGIN; ${cambio};`);
      await assert.rejects(db.exec(migracion), /no son las conocidas/);
      await db.exec("ROLLBACK");
    }
    assert.equal(await mover(db, conBloqueo[0]), 1);
  });

  await check("la reversion devuelve la regla anterior y se puede volver a aplicar", async () => {
    await db.exec(reversion);
    assert.equal(await reescribir(db, conBloqueo[0]), 1);
    assert.deepEqual(await loDeSiempre(db), siempre);
    await db.exec(migracion);
    assert.equal(await reescribir(db, conBloqueo[0]), "42501");
  });

  console.log(`${checks} comprobaciones de editar una oferta`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
