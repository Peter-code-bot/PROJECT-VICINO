// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261222235200_aviso_de_resena_con_su_lado: el aviso «Nueva reseña» guarda si
// llego por una venta o por una compra, y la campana abre la pantalla que la enseña.
//
// Las funciones salen de las migraciones que las crearon, no de una copia. La del aviso
// lleva ademas el cambio que 20261003213000 le hizo dentro de la base; que ese cuerpo es el
// de produccion lo comprueba la propia migracion, por su huella.
//
//   pnpm exec tsx scripts/test-aviso-de-resena-sql.ts
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { getNotificationHref } from "../apps/web/lib/notificaciones/destino";

const root = fileURLToPath(new URL("../", import.meta.url));
const leer = async (archivo: string) => (await readFile(path.join(root, archivo), "utf8")).replace(/\r\n/g, "\n");

const NOMBRE = "20261222235200_aviso_de_resena_con_su_lado";
const PANEL = "/seller/reviews";
const PERFIL = "/perfil?tab=reviews";
const clara = "00000000-0000-4000-8000-000000000001";
const lupe = "00000000-0000-4000-8000-000000000002";
const beto = "00000000-0000-4000-8000-000000000003";
const vende: Record<string, boolean> = { [clara]: false, [lupe]: true, [beto]: true };

type Lado = "buyer_to_seller" | "seller_to_buyer";

const tramo = (texto: string, desde: string, hasta: string) => {
  const i = texto.indexOf(desde);
  const j = texto.indexOf(hasta, i);
  assert.ok(i >= 0 && j >= 0, `no esta en la migracion: ${desde}`);
  return texto.slice(i, j + hasta.length);
};

const BASE = `
  CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
  -- Lo que Supabase da por defecto a las funciones de public.
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
  CREATE TYPE public.review_type AS ENUM ('buyer_to_seller', 'seller_to_buyer');
  CREATE TABLE public.profiles (id uuid PRIMARY KEY, nombre text, es_vendedor boolean, seller_type text, nombre_negocio text);
  CREATE TABLE public.notifications (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, tipo text, titulo text, mensaje text,
    data jsonb DEFAULT '{}', leida boolean, created_at timestamptz
  );
  CREATE TABLE public.reviews (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sale_confirmation_id uuid DEFAULT gen_random_uuid(),
    reviewer_id uuid, reviewed_id uuid, review_type public.review_type NOT NULL, rating integer
  );
  INSERT INTO public.profiles VALUES
    ('${clara}', 'Clara', false, null, null),
    ('${lupe}', 'Lupe', true, 'business', 'Pan de Lupe'),
    ('${beto}', 'Beto', true, 'casual', null);
`;

async function abrirBase() {
  const db = new PGlite();
  const avisos = await leer("supabase/migrations/20260411000002_notification_triggers.sql");
  const identidad = await leer("supabase/migrations/20261003213000_identidad_publica_modo_tienda.sql");
  const original = tramo(avisos, "CREATE OR REPLACE FUNCTION notify_new_review()", "EXECUTE FUNCTION notify_new_review();");
  const vigente = original.replace("SELECT nombre INTO", "SELECT public.profile_public_name(nombre, es_vendedor, seller_type, nombre_negocio) INTO");
  assert.notEqual(vigente, original);
  await db.exec(BASE);
  await db.exec(tramo(identidad, "CREATE OR REPLACE FUNCTION public.profile_public_name(", "TO anon, authenticated, service_role;"));
  await db.exec(tramo(avisos, "CREATE OR REPLACE FUNCTION create_notification(", "$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;"));
  await db.exec(vigente);
  return db;
}

interface Aviso {
  user_id: string;
  tipo: string;
  titulo: string;
  mensaje: string;
  data: Record<string, unknown>;
}

/** Deja una reseña y devuelve su aviso con la pantalla que abre a quien lo recibe. */
async function resenar(db: PGlite, de: string, a: string, lado: Lado) {
  const { rows } = await db.query<{ id: string; venta: string }>(
    "INSERT INTO reviews (reviewer_id, reviewed_id, review_type, rating) VALUES ($1, $2, $3, 5) RETURNING id, sale_confirmation_id AS venta",
    [de, a, lado],
  );
  const { id, venta } = rows[0]!;
  const { rows: avisos } = await db.query<Aviso>(
    "SELECT user_id, tipo, titulo, mensaje, data FROM notifications WHERE data ->> 'review_id' = $1", [id],
  );
  assert.equal(avisos.length, 1, "un aviso por reseña");
  const aviso = avisos[0]!;
  return { id, venta, aviso, abre: getNotificationHref(aviso.tipo, aviso.data, vende[a]) };
}

const funcion = async (db: PGlite) =>
  (await db.query(`
    SELECT p.prosrc, p.prosecdef, p.proconfig, p.proowner, p.proacl::text AS permisos,
           (SELECT count(*)::int FROM pg_trigger t WHERE t.tgfoid = p.oid AND t.tgenabled = 'O') AS disparadores
      FROM pg_proc p WHERE p.oid = 'public.notify_new_review()'::regprocedure`)).rows[0] as Record<string, unknown>;

const guardados = async (db: PGlite) => (await db.query("SELECT * FROM notifications ORDER BY id")).rows;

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
  const antes = await funcion(db);

  await check("antes de la migracion, la reseña que Lupe recibe por una compra abre su panel, donde no sale", async () => {
    const { id, venta, aviso, abre } = await resenar(db, beto, lupe, "seller_to_buyer");
    assert.deepEqual(aviso.data, { review_id: id, sale_id: venta });
    assert.equal(abre, PANEL);
  });

  await check("aplicarla no toca los avisos que ya estaban", async () => {
    const previos = await guardados(db);
    assert.equal(previos.length, 1);
    await db.exec(migracion);
    assert.deepEqual(await guardados(db), previos);
  });

  await check("despues, cada reseña abre la pantalla que la enseña", async () => {
    const porCompra = await resenar(db, beto, lupe, "seller_to_buyer");
    assert.deepEqual(porCompra.aviso, {
      user_id: lupe,
      tipo: "review_reminder",
      titulo: "Nueva reseña",
      mensaje: "Beto te dejó una reseña de 5 estrellas",
      data: { review_id: porCompra.id, sale_id: porCompra.venta, review_type: "seller_to_buyer" },
    });
    assert.equal(porCompra.abre, PERFIL);

    const porVenta = await resenar(db, clara, lupe, "buyer_to_seller");
    assert.equal(porVenta.aviso.mensaje, "Clara te dejó una reseña de 5 estrellas");
    assert.equal(porVenta.aviso.data.review_type, "buyer_to_seller");
    assert.equal(porVenta.abre, PANEL);

    // Clara no vende: al panel no entra.
    const deClara = await resenar(db, lupe, clara, "seller_to_buyer");
    assert.equal(deClara.aviso.mensaje, "Pan de Lupe te dejó una reseña de 5 estrellas");
    assert.equal(deClara.abre, PERFIL);
  });

  await check("solo cambia el cuerpo: mismos permisos, dueno, search_path y disparador", async () => {
    const { prosrc, ...resto } = await funcion(db);
    const { prosrc: anterior, ...restoAntes } = antes;
    assert.notEqual(prosrc, anterior);
    assert.deepEqual(resto, restoAntes);
    assert.equal(resto.disparadores, 1);
    assert.match(String(resto.permisos), /authenticated=X/);
  });

  await check("se puede repetir", async () => {
    const previos = await guardados(db);
    const previa = await funcion(db);
    await db.exec(migracion);
    assert.deepEqual(await guardados(db), previos);
    assert.deepEqual(await funcion(db), previa);
  });

  await check("la reversion devuelve el cuerpo anterior, letra por letra, y se puede volver a aplicar", async () => {
    await db.exec(reversion);
    assert.deepEqual(await funcion(db), antes);
    await db.exec(reversion);
    assert.deepEqual(await funcion(db), antes);
    await db.exec(migracion);
    assert.equal((await resenar(db, beto, lupe, "seller_to_buyer")).abre, PERFIL);
  });

  await check("si el texto llega con los acentos estropeados, se detienen y no cambia nada", async () => {
    const previa = await funcion(db);
    for (const sql of [migracion, reversion]) {
      await assert.rejects(db.exec(sql.replace("'Nueva reseña'", "'Nueva reseÃ±a'")), /no quedo como se espera/);
      assert.deepEqual(await funcion(db), previa);
    }
  });

  await check("si la funcion viva es otra, ni la migracion ni la reversion la tocan", async () => {
    await db.exec("CREATE OR REPLACE FUNCTION public.notify_new_review() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END; $$");
    const otra = await funcion(db);
    for (const sql of [migracion, reversion]) {
      await assert.rejects(db.exec(sql), /no es la conocida/);
      assert.deepEqual(await funcion(db), otra);
    }
  });

  await db.close();
  console.log(`\n${checks} comprobaciones, todas bien`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
