// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261222190000_aviso_de_oferta_recibida: quien publico una solicitud recibe
// un aviso en la campana cuando le hacen una oferta, y ningun fallo del aviso impide
// guardar la oferta.
//
// Las tablas, los permisos y las politicas salen de las migraciones que las crearon, no
// de una copia. Las ofertas entran con SET ROLE authenticated, como desde la app.
//
//   pnpm exec tsx scripts/test-aviso-de-oferta-sql.ts
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const root = fileURLToPath(new URL("../", import.meta.url));
const leer = async (archivo: string) => (await readFile(path.join(root, archivo), "utf8")).replace(/\r\n/g, "\n");

const NOMBRE = "20261222190000_aviso_de_oferta_recibida";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const CLARA = id(1); // publica las solicitudes
const VENDEDORES = [id(2), id(3), id(4), id(5)] as const;
const [LUPE, BETO, ANA, IVAN] = VENDEDORES;

const tramo = (texto: string, desde: string, hasta: string) => {
  const i = texto.indexOf(desde);
  const j = texto.indexOf(hasta, i);
  assert.ok(i >= 0 && j >= 0, `no esta en la migracion: ${desde}`);
  return texto.slice(i, j + hasta.length);
};

async function abrirBase() {
  const db = new PGlite();
  const solicitudes = await leer("supabase/migrations/20260710000001_purchase_requests.sql");
  const avisos = await leer("supabase/migrations/20260320000014_notifications.sql");
  const permisos = await leer("supabase/migrations/20260826310000_notifications_anon_no_pinta_nada.sql");
  const suspension = await leer("supabase/migrations/20260912120000_suspension_impide_escribir.sql");
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    -- Lo que Supabase da por defecto a lo que se crea en public.
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
    CREATE SCHEMA auth; CREATE SCHEMA vicino_guard; CREATE PUBLICATION supabase_realtime;
    GRANT USAGE ON SCHEMA auth, vicino_guard TO anon, authenticated, service_role;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE FUNCTION vicino_guard.cuenta_suspendida() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
    CREATE TABLE public.profiles (id uuid PRIMARY KEY, nombre text);
    CREATE TABLE public.products_services (id uuid PRIMARY KEY);
    CREATE TABLE public.user_blocks (blocker_id uuid, blocked_id uuid);
    ALTER TABLE public.user_blocks ENABLE ROW LEVEL SECURITY;
    INSERT INTO public.profiles VALUES
      ('${CLARA}', 'Clara'), ('${LUPE}', 'Lupe'), ('${BETO}', 'Beto'), ('${ANA}', 'Ana'), ('${IVAN}', 'Ivan');`);
  await db.exec(tramo(solicitudes, "DO $$ BEGIN\n  CREATE TYPE request_status", "END $$;"));
  await db.exec(tramo(solicitudes, "CREATE TABLE IF NOT EXISTS purchase_requests (", "\n);").replace("geography(POINT, 4326)", "point"));
  await db.exec(tramo(solicitudes, "CREATE TABLE IF NOT EXISTS request_responses (", "\n);"));
  await db.exec("ALTER TABLE purchase_requests ENABLE ROW LEVEL SECURITY; CREATE POLICY ver ON purchase_requests FOR SELECT USING (true);");
  await db.exec(tramo(solicitudes, "ALTER TABLE request_responses ENABLE ROW LEVEL SECURITY;", "FOR DELETE USING (seller_id = auth.uid());"));
  await db.exec(tramo(suspension, 'alter policy "request_responses_insert"', ");\n\n"));
  await db.exec(avisos);
  await db.exec(permisos);
  return db;
}

interface Aviso {
  user_id: string;
  tipo: string;
  titulo: string;
  mensaje: string;
  data: Record<string, unknown>;
  leida: boolean;
}

const avisos = async (db: PGlite) =>
  (await db.query<Aviso>("SELECT user_id, tipo, titulo, mensaje, data, leida FROM notifications ORDER BY created_at, id")).rows;
const ofertas = async (db: PGlite, solicitud: string) =>
  (await db.query("SELECT 1 FROM request_responses WHERE request_id = $1", [solicitud])).rows.length;

let publicadas = 0;
/** Una solicitud abierta de Clara. */
async function publicar(db: PGlite, titulo: string) {
  const solicitud = id(100 + ++publicadas);
  await db.query(
    "INSERT INTO purchase_requests (id, buyer_id, title, expires_at) VALUES ($1, $2, $3, now() + interval '3 days')",
    [solicitud, CLARA, titulo],
  );
  return solicitud;
}

async function como<T>(db: PGlite, quien: string, hacer: () => Promise<T>) {
  await db.exec(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${quien}', false)`);
  try {
    return await hacer();
  } finally {
    await db.exec("RESET ROLE");
  }
}

/** La misma escritura que hace la app en offers-list.tsx. */
const ofertar = (db: PGlite, quien: string, solicitud: string) =>
  como(db, quien, () =>
    db.query("INSERT INTO request_responses (request_id, seller_id, message_offer, price_offer) VALUES ($1, $2, 'Te la dejo barata', 850)", [solicitud, quien]),
  );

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
  const silla = await publicar(db, "Busco silla");

  await check("antes de la migracion, una oferta no avisa a nadie", async () => {
    await ofertar(db, LUPE, silla);
    assert.equal(await ofertas(db, silla), 1);
    assert.deepEqual(await avisos(db), []);
  });

  await check("aplicarla, aunque sea dos veces, no avisa de las ofertas que ya estaban", async () => {
    await db.exec(migracion);
    await db.exec(migracion);
    assert.deepEqual(await avisos(db), []);
  });

  const mesa = await publicar(db, 'Mesa "grande" de 100 %');
  await check("despues, quien publico recibe un aviso con su solicitud, y solo esa persona lo ve", async () => {
    await ofertar(db, LUPE, mesa);
    // Ni el nombre, ni el precio, ni el mensaje de quien oferta.
    assert.deepEqual(await avisos(db), [{
      user_id: CLARA,
      tipo: "solicitud_oferta",
      titulo: "Nueva oferta",
      mensaje: 'Recibiste una oferta en "Mesa "grande" de 100 %"',
      data: { request_id: mesa, seller_id: LUPE },
      leida: false,
    }]);
    assert.equal((await como(db, CLARA, () => avisos(db))).length, 1);
    assert.equal((await como(db, LUPE, () => avisos(db))).length, 0);
  });

  await check("cada persona que oferta avisa, aunque haya avisos sin leer", async () => {
    await ofertar(db, BETO, mesa);
    await ofertar(db, BETO, silla);
    assert.deepEqual((await avisos(db)).map(({ data }) => [data.request_id, data.seller_id]), [[mesa, LUPE], [mesa, BETO], [silla, BETO]]);
  });

  await check("quitar la oferta y enviarla otra vez no repite el aviso, ni aunque ya se haya leido", async () => {
    await como(db, CLARA, () => db.query("UPDATE notifications SET leida = true WHERE user_id = $1", [CLARA]));
    const antes = await avisos(db);
    await como(db, LUPE, () => db.query("DELETE FROM request_responses WHERE request_id = $1 AND seller_id = $2", [mesa, LUPE]));
    await ofertar(db, LUPE, mesa);
    assert.equal(await ofertas(db, mesa), 2);
    assert.deepEqual(await avisos(db), antes);
  });

  await check("entre cuentas bloqueadas no hay aviso, bloquee quien bloquee", async () => {
    const lampara = await publicar(db, "Lampara");
    await db.query("INSERT INTO user_blocks VALUES ($1, $2), ($3, $1)", [CLARA, ANA, IVAN]);
    const antes = await avisos(db);
    await ofertar(db, ANA, lampara);
    await ofertar(db, IVAN, lampara);
    assert.deepEqual(await avisos(db), antes);
    await ofertar(db, BETO, lampara);
    assert.equal((await avisos(db)).length, antes.length + 1, "quien no tiene bloqueo si avisa");
  });

  await check("si el aviso falla, la oferta se guarda igual", async () => {
    const reloj = await publicar(db, "Reloj");
    const antes = await avisos(db);
    await db.exec("ALTER TABLE notifications ADD CONSTRAINT aviso_roto CHECK (tipo <> 'solicitud_oferta') NOT VALID");
    await ofertar(db, LUPE, reloj);
    assert.equal(await ofertas(db, reloj), 1);
    assert.deepEqual(await avisos(db), antes);
    await db.exec("ALTER TABLE notifications DROP CONSTRAINT aviso_roto");
  });

  await check("la funcion corre como su dueno, con la ruta cerrada, y no se puede llamar desde la API", async () => {
    const { rows } = await db.query(`
      SELECT p.prosecdef, p.proconfig, r.rol, has_function_privilege(r.rol, p.oid, 'EXECUTE') AS puede
        FROM pg_proc p, (VALUES ('anon'), ('authenticated')) r(rol)
       WHERE p.oid = 'public.notify_request_offer()'::regprocedure ORDER BY r.rol`);
    assert.deepEqual(rows, ["anon", "authenticated"].map((rol) => ({ prosecdef: true, proconfig: ['search_path=""'], rol, puede: false })));
  });

  await check("la reversion apaga los avisos sin perder ninguno, y volver a aplicar los enciende", async () => {
    const banco = await publicar(db, "Banco");
    const antes = await avisos(db);
    await db.exec(reversion);
    await ofertar(db, LUPE, banco);
    assert.equal(await ofertas(db, banco), 1);
    assert.deepEqual(await avisos(db), antes);
    await db.exec(migracion);
    await ofertar(db, BETO, banco);
    assert.equal((await avisos(db)).length, antes.length + 1);
  });

  await db.close();
  console.log(`\n${checks} comprobaciones del aviso de una oferta recibida`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
