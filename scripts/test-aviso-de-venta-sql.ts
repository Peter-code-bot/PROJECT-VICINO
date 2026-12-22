// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261222180000_aviso_de_venta_abre_su_chat: el aviso «Confirmación de
// venta» guarda el chat de esa venta y la campana abre ese chat, no la lista.
//
// Las funciones salen de las migraciones que las crearon, no de una copia. La del
// aviso lleva ademas el cambio que 20261003213000 le hizo dentro de la base; que ese
// cuerpo es el de produccion lo comprueba la propia migracion, por su huella.
//
//   pnpm exec tsx scripts/test-aviso-de-venta-sql.ts
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { getNotificationHref } from "../apps/web/lib/notificaciones/destino";

const root = fileURLToPath(new URL("../", import.meta.url));
const leer = async (archivo: string) => (await readFile(path.join(root, archivo), "utf8")).replace(/\r\n/g, "\n");

const NOMBRE = "20261222180000_aviso_de_venta_abre_su_chat";
const comprador = "00000000-0000-4000-8000-000000000001";
const vendedor = "00000000-0000-4000-8000-000000000002";
const producto = "10000000-0000-4000-8000-000000000001";
const chat = "20000000-0000-4000-8000-000000000001";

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
  CREATE TABLE public.profiles (id uuid PRIMARY KEY, nombre text, es_vendedor boolean, seller_type text, nombre_negocio text);
  CREATE TABLE public.products_services (id uuid PRIMARY KEY, titulo text);
  CREATE TABLE public.notifications (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, tipo text, titulo text, mensaje text,
    data jsonb DEFAULT '{}', leida boolean, created_at timestamptz
  );
  CREATE TABLE public.sale_confirmations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), chat_id uuid, product_id uuid, buyer_id uuid, seller_id uuid, initiated_by uuid
  );
  INSERT INTO public.profiles VALUES
    ('${comprador}', 'Clara', false, null, null),
    ('${vendedor}', 'Lupe', true, 'business', 'Pan de Lupe');
  INSERT INTO public.products_services VALUES ('${producto}', 'Concha');
`;

async function abrirBase() {
  const db = new PGlite();
  const avisos = await leer("supabase/migrations/20260411000002_notification_triggers.sql");
  const identidad = await leer("supabase/migrations/20261003213000_identidad_publica_modo_tienda.sql");
  const original = tramo(avisos, "CREATE OR REPLACE FUNCTION notify_sale_confirmation_created()", "EXECUTE FUNCTION notify_sale_confirmation_created();");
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
  mensaje: string;
  data: Record<string, unknown>;
}

/** Registra una venta y devuelve su aviso con el sitio al que lleva la campana. */
async function vender(db: PGlite, inicia: string, enChat: string | null) {
  const { rows } = await db.query<{ id: string }>(
    "INSERT INTO sale_confirmations (chat_id, product_id, buyer_id, seller_id, initiated_by) VALUES ($1, $2, $3, $4, $5) RETURNING id",
    [enChat, producto, comprador, vendedor, inicia],
  );
  const venta = rows[0]!.id;
  const { rows: avisos } = await db.query<Aviso>("SELECT user_id, tipo, mensaje, data FROM notifications WHERE data ->> 'sale_id' = $1", [venta]);
  assert.equal(avisos.length, 1, "un aviso por venta");
  const aviso = avisos[0]!;
  return { venta, aviso, abre: getNotificationHref(aviso.tipo, aviso.data) };
}

const funcion = async (db: PGlite) =>
  (await db.query(`
    SELECT p.prosrc, p.prosecdef, p.proconfig, p.proowner, p.proacl::text AS permisos,
           (SELECT count(*)::int FROM pg_trigger t WHERE t.tgfoid = p.oid AND t.tgenabled = 'O') AS disparadores
      FROM pg_proc p WHERE p.oid = 'public.notify_sale_confirmation_created()'::regprocedure`)).rows[0] as Record<string, unknown>;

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

  await check("antes de la migracion, el aviso de una venta con chat abre la lista", async () => {
    const { venta, aviso, abre } = await vender(db, comprador, chat);
    assert.deepEqual(aviso.data, { sale_id: venta, product_id: producto });
    assert.equal(abre, "/chat");
  });

  await check("aplicarla no toca los avisos que ya estaban", async () => {
    const previos = await guardados(db);
    assert.equal(previos.length, 1);
    await db.exec(migracion);
    assert.deepEqual(await guardados(db), previos);
  });

  await check("despues, el aviso abre el chat de esa venta, la inicie quien la inicie", async () => {
    const delComprador = await vender(db, comprador, chat);
    assert.deepEqual(delComprador, {
      venta: delComprador.venta,
      aviso: {
        user_id: vendedor,
        tipo: "sale_confirmation",
        mensaje: 'Clara quiere confirmar la venta de "Concha"',
        data: { sale_id: delComprador.venta, product_id: producto, chat_id: chat },
      },
      abre: `/chat/${chat}`,
    });
    const delVendedor = await vender(db, vendedor, chat);
    assert.equal(delVendedor.aviso.user_id, comprador);
    assert.equal(delVendedor.aviso.mensaje, 'Pan de Lupe quiere confirmar la venta de "Concha"');
    assert.equal(delVendedor.abre, `/chat/${chat}`);
  });

  await check("una venta sin chat se registra igual y su aviso abre la lista", async () => {
    assert.equal((await vender(db, comprador, null)).abre, "/chat");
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
    assert.equal((await vender(db, comprador, chat)).abre, `/chat/${chat}`);
  });

  await check("si el texto llega con los acentos estropeados, se detienen y no cambia nada", async () => {
    const previa = await funcion(db);
    for (const sql of [migracion, reversion]) {
      await assert.rejects(db.exec(sql.replace("Confirmación", "ConfirmaciÃ³n")), /no quedo como se espera/);
      assert.deepEqual(await funcion(db), previa);
    }
  });

  await check("si la funcion viva es otra, ni la migracion ni la reversion la tocan", async () => {
    await db.exec("CREATE OR REPLACE FUNCTION public.notify_sale_confirmation_created() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END; $$");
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
