// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261222180000_aviso_de_venta_abre_su_chat: el aviso «Confirmación de
// venta» guarda el chat de esa venta y la campana abre ese chat, no la lista.
//
// Y 20261231002900_avisos_de_venta_que_se_repiten: la misma venta propuesta y cancelada en un
// rato corto pone al día su aviso en vez de sumar otro, y una venta sin chat abre el de los dos.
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
const REPETIDOS = "20261231002900_avisos_de_venta_que_se_repiten";
const comprador = "00000000-0000-4000-8000-000000000001";
const vendedor = "00000000-0000-4000-8000-000000000002";
const producto = "10000000-0000-4000-8000-000000000001";
const otroProducto = "10000000-0000-4000-8000-000000000002";
const otraPersona = "00000000-0000-4000-8000-000000000003";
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
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), chat_id uuid, product_id uuid, buyer_id uuid, seller_id uuid, initiated_by uuid,
    status text NOT NULL DEFAULT 'pending_confirmation', cancelled_by uuid, created_at timestamptz DEFAULT now()
  );
  CREATE TABLE public.chats (id uuid PRIMARY KEY, comprador_id uuid, vendedor_id uuid);
  CREATE UNIQUE INDEX idx_chats_pair ON public.chats (LEAST(comprador_id, vendedor_id), GREATEST(comprador_id, vendedor_id));
  CREATE SCHEMA supabase_migrations;
  CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY);
  INSERT INTO public.profiles VALUES
    ('${comprador}', 'Clara', false, null, null),
    ('${vendedor}', 'Lupe', true, 'business', 'Pan de Lupe');
  INSERT INTO public.products_services VALUES ('${producto}', 'Concha'), ('${otroProducto}', 'Oreja');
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

interface Propuesta {
  /** Hace cuántos minutos se propuso. */
  hace: number;
  inicia?: string;
  compra?: string;
  publicacion?: string;
  enChat?: string | null;
  /** Cómo acabó: la canceló esa persona, la rechazó quien la recibió, se completó o sigue abierta. */
  cierra?: "quien la propuso" | "la otra" | "completa";
}

/** Registra una venta de hace `hace` minutos, y luego la cierra. */
async function proponer(db: PGlite, { hace, inicia = vendedor, compra = comprador, publicacion = producto, enChat = chat, cierra }: Propuesta) {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO sale_confirmations (chat_id, product_id, buyer_id, seller_id, initiated_by, created_at)
     VALUES ($1, $2, $3, $4, $5, now() - make_interval(mins => $6)) RETURNING id`,
    [enChat, publicacion, compra, vendedor, inicia, hace]);
  const venta = rows[0]!.id;
  if (cierra) {
    const otra = inicia === vendedor ? compra : vendedor;
    await db.query("UPDATE sale_confirmations SET status = $2, cancelled_by = $3 WHERE id = $1",
      [venta, cierra === "completa" ? "completed" : "cancelled", cierra === "completa" ? null : cierra === "la otra" ? otra : inicia]);
  }
  return venta;
}

/** Los avisos de la campana, el más nuevo primero. */
const campana = async (db: PGlite) =>
  (await db.query<Aviso & { id: string; leida: boolean; hace_rato: boolean }>(
    "SELECT id, user_id, tipo, mensaje, data, leida, created_at < now() - interval '1 second' AS hace_rato FROM notifications ORDER BY created_at DESC, id")).rows;

async function avisosQueSeRepiten() {
  const migracion = await leer(`supabase/migrations/${REPETIDOS}.sql`);
  const reversion = await leer(`docs/rollback/${REPETIDOS}_rollback.sql`);
  const db = await abrirBase();
  await db.exec(await leer(`supabase/migrations/${NOMBRE}.sql`));
  await db.exec("REVOKE EXECUTE ON FUNCTION public.notify_sale_confirmation_created() FROM PUBLIC, anon, authenticated");
  const antes = await funcion(db);
  /** Cada caso empieza sin ventas, sin chats y sin avisos. */
  const deCero = async (hacer: () => Promise<void>) => {
    await db.exec("BEGIN");
    try { await hacer(); } finally { await db.exec("ROLLBACK"); }
  };

  await check("repetidos: la migracion no lleva ninguna de las palabras que necesitan a su dueno en pantalla", async () => {
    assert.doesNotMatch(migracion, /delete|drop|truncate/i);
  });

  await check("repetidos: se aplica dos veces, y conserva permisos, dueno y disparador", async () => {
    await db.exec(migracion);
    await db.exec(migracion);
    const { prosrc, proconfig, ...resto } = await funcion(db);
    const { prosrc: cuerpoDeAntes, proconfig: rutaDeAntes, ...restoDeAntes } = antes;
    assert.notEqual(prosrc, cuerpoDeAntes);
    assert.deepEqual([rutaDeAntes, proconfig], [["search_path=public"], ['search_path=""']]);
    assert.deepEqual(resto, restoDeAntes);
  });

  await check("repetidos: cinco vueltas de la misma venta dejan un aviso, el de la ultima, sin leer y arriba", async () => {
    await deCero(async () => {
      const primera = await proponer(db, { hace: 8, cierra: "quien la propuso" });
      const [aviso] = await campana(db);
      assert.deepEqual([aviso?.user_id, aviso?.data.sale_id], [comprador, primera]);
      // La persona ya lo leyo, y despues le llego otra cosa.
      await db.exec("UPDATE notifications SET leida = true, created_at = now() - interval '8 minutes'");
      for (const hace of [6, 4, 2]) await proponer(db, { hace, cierra: "quien la propuso" });
      await db.exec("UPDATE products_services SET titulo = 'Concha de vainilla'");
      const ultima = await proponer(db, { hace: 0 });
      const quedan = await campana(db);
      assert.equal(quedan.length, 1);
      assert.deepEqual(quedan[0], {
        id: aviso!.id, user_id: comprador, tipo: "sale_confirmation", leida: false, hace_rato: false,
        mensaje: 'Pan de Lupe quiere confirmar la venta de "Concha de vainilla"',
        data: { sale_id: ultima, product_id: producto, chat_id: chat },
      });
    });
  });

  await check("repetidos: la primera, y la que no es la misma o ya no es de hace un rato, tienen su aviso", async () => {
    const anterior: Propuesta = { hace: 5, cierra: "quien la propuso" };
    const casos: [string, Propuesta, Propuesta][] = [
      ["de otra publicacion", anterior, { hace: 0, publicacion: otroProducto }],
      ["con otra persona", anterior, { hace: 0, compra: otraPersona }],
      ["la propone la otra", anterior, { hace: 0, inicia: comprador }],
      ["la anterior la rechazo la otra", { ...anterior, cierra: "la otra" }, { hace: 0 }],
      ["la anterior se completo", { ...anterior, cierra: "completa" }, { hace: 0 }],
      ["la anterior sigue abierta", { hace: 5 }, { hace: 0 }],
      ["la anterior es de hace mas de diez minutos", { ...anterior, hace: 11 }, { hace: 0 }],
    ];
    for (const [caso, primera, segunda] of casos) {
      await deCero(async () => {
        const ventas = [await proponer(db, primera), await proponer(db, segunda)];
        assert.deepEqual((await campana(db)).map(({ data }) => data.sale_id).sort(), ventas.sort(), caso);
      });
    }
  });

  await check("repetidos: si el aviso anterior ya no esta, sale uno nuevo", async () => {
    await deCero(async () => {
      await proponer(db, { hace: 5, cierra: "quien la propuso" });
      await db.exec("DELETE FROM notifications");
      const venta = await proponer(db, { hace: 0 });
      assert.deepEqual((await campana(db)).map(({ data }) => data.sale_id), [venta]);
    });
  });

  await check("repetidos: no toca otros avisos de la misma venta ni los de otra persona", async () => {
    await deCero(async () => {
      const primera = await proponer(db, { hace: 5, cierra: "quien la propuso" });
      await db.query(
        `INSERT INTO notifications (user_id, tipo, titulo, mensaje, data) VALUES
           ($1, 'sale_confirmation', 'Venta vencida', 'a', jsonb_build_object('sale_id', $3::text)),
           ($1, 'venta_cancelada', 'Venta cancelada', 'b', jsonb_build_object('sale_id', $3::text)),
           ($2, 'sale_confirmation', 'Confirmación de venta', 'c', jsonb_build_object('sale_id', $3::text))`,
        [comprador, otraPersona, primera]);
      await proponer(db, { hace: 0 });
      assert.deepEqual((await campana(db)).filter(({ data }) => data.sale_id === primera).map(({ mensaje }) => mensaje).sort(), ["a", "b", "c"]);
    });
  });

  await check("repetidos: una venta sin chat abre el de esas dos personas, lo haya abierto quien lo haya abierto", async () => {
    for (const [abrio, contesto] of [[comprador, vendedor], [vendedor, comprador]]) {
      await deCero(async () => {
        await db.query("INSERT INTO chats VALUES ($1, $2, $3), (gen_random_uuid(), $4, $3)", [chat, abrio, contesto, otraPersona]);
        await proponer(db, { hace: 0, enChat: null });
        const [aviso] = await campana(db);
        assert.equal(getNotificationHref(aviso!.tipo, aviso!.data), `/chat/${chat}`);
      });
    }
    // Sin chat entre los dos, la lista.
    await deCero(async () => {
      await db.query("INSERT INTO chats VALUES ($1, $2, $3)", [chat, otraPersona, vendedor]);
      await proponer(db, { hace: 0, enChat: null });
      const [aviso] = await campana(db);
      assert.equal(getNotificationHref(aviso!.tipo, aviso!.data), "/chat");
    });
  });

  await check("repetidos: la reversion devuelve la funcion de antes, dos veces, y quita su renglon", async () => {
    await db.exec("INSERT INTO supabase_migrations.schema_migrations VALUES ('20261231002900'), ('1')");
    await db.exec(reversion);
    await db.exec(reversion);
    assert.deepEqual(await funcion(db), antes);
    assert.deepEqual((await db.query("SELECT version FROM supabase_migrations.schema_migrations")).rows, [{ version: "1" }]);
    await db.exec(migracion);
  });

  await check("repetidos: con los acentos estropeados o con otra funcion viva, se detiene y no cambia nada", async () => {
    const previa = await funcion(db);
    await assert.rejects(db.exec(migracion.replace("'Confirmación de venta', v_mensaje", "'ConfirmaciÃ³n de venta', v_mensaje")), /no quedo como se esperaba/);
    assert.deepEqual(await funcion(db), previa);
    await db.exec("CREATE OR REPLACE FUNCTION public.notify_sale_confirmation_created() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END; $$");
    const otra = await funcion(db);
    await assert.rejects(db.exec(migracion), /no es el revisado/);
    await assert.rejects(db.exec(reversion), /no es el revisado/);
    await db.exec("ROLLBACK");
    assert.deepEqual(await funcion(db), otra);
  });

  await db.close();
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

  await avisosQueSeRepiten();

  await db.close();
  console.log(`\n${checks} comprobaciones, todas bien`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
