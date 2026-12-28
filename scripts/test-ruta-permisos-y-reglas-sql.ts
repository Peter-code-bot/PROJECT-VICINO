/**
 * 20261231002600: doce funciones con su ruta de búsqueda fija, las de disparador sin permiso para pedirse por su nombre y once
 * reglas de acceso que preguntan quién es una vez por consulta. En PGlite: sin red, cuentas ni llaves reales.
 *
 * Nada de eso cambia lo que alguien ve o puede hacer. Aquí se comprueba así: con filas de varias personas, cada quien lee e
 * intenta escribir lo mismo antes y después, y el resultado sale idéntico. Los disparadores corren con el rol de la app.
 *
 *   pnpm exec tsx scripts/test-ruta-permisos-y-reglas-sql.ts
 */
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import test, { after, before } from "node:test";
import { leerDelRepo } from "./lib/pglite-moderacion";
import { crearBaseSolicitudes } from "./lib/pglite-solicitudes";
import { aplicar, bloque, foto, revertir, sinDejarHuella } from "./lib/probar-migracion";
import { funcionDe, funcionesQueEscribe } from "./lib/migraciones.mjs";

const NOMBRE = "20261231002600_ruta_y_permisos_de_disparadores_y_reglas";
const MIGRACION = `supabase/migrations/${NOMBRE}.sql`;
const REGRESO = `docs/rollback/${NOMBRE}_rollback.sql`;

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [ANA, BETO, CARO, SUSPENDIDA, BLOQUEADA] = [1, 2, 3, 4, 5].map(id) as [string, string, string, string, string];
const CHAT = id(20);
const SILLA = id(30);
const MESA = id(31);
const HECHA = id(40);
const PENDIENTE = id(41);
const CON_BLOQUEADA = id(42);
const [ABIERTA, CERRADA, VENCIDA, DE_BETO] = [50, 51, 52, 53].map(id) as [string, string, string, string];
const PERSONAS: Record<string, string | null> = {
  nadie: null, compra: ANA, vende: BETO, ajena: CARO, suspendida: SUSPENDIDA, bloqueada: BLOQUEADA,
};

/** La última migración que escribe esa función, y su texto. */
const migraciones = readdirSync(new URL("../supabase/migrations/", import.meta.url)).filter((f) => f.endsWith(".sql")).sort()
  .map((f) => f.slice(0, -4)).filter((f) => f < NOMBRE);
const escriben = new Map<string, string>();
for (const migracion of migraciones) for (const f of funcionesQueEscribe(migracion)) escriben.set(f, migracion);

let db: Awaited<ReturnType<typeof crearBaseSolicitudes>>;
after(() => db.close());

const politica = async (archivo: string, desde: RegExp): Promise<string> => {
  const texto = desde.exec(await leerDelRepo(`supabase/migrations/${archivo}.sql`))?.[0];
  assert.ok(texto, `${archivo} ya no trae ${desde}`);
  return texto;
};

/** Las doce sin ruta: su nombre y el cuerpo de su última migración. */
const SIN_RUTA = [
  "apple_registros_tope", "auto_confirm_initiator", "block_audit_log_mutation", "block_critical_reports_delete",
  "check_max_3_categories", "expire_stale_confirmations", "generate_product_slug", "handle_updated_at", "loyalty_nombre_corto",
  "loyalty_versiones_inmutables", "prevent_frozen_update", "protect_critical_reports_audit_trail",
];

/** Los nombres de la lista de permisos, como los trae la migración. */
async function deDisparador(): Promise<string[]> {
  const lista = /ARRAY ARRAY\[([\s\S]*?)\]/.exec(await bloque(MIGRACION, "permisos"))?.[1] ?? "";
  return [...lista.matchAll(/'([^']+)'/g)].map((m) => (m[1] as string).replace("reports_%", "reports_delete"));
}

const existen = async (nombres: string[]) => new Set((await db.query<{ n: string }>(
  "select proname as n from pg_proc where pronamespace = 'public'::regnamespace and proname = any($1)", [nombres])).rows.map(({ n }) => n));

/**
 * Las de disparador que esta base no trae: una con ese nombre que anota que corrió, colgada de public.t_todas. Lo que se mira
 * es si el permiso le hace falta al disparador, no su cuerpo.
 */
async function lasDemas(): Promise<string[]> {
  const nombres = await deDisparador();
  const hay = await existen(nombres);
  const faltan = nombres.filter((n) => !hay.has(n));
  await db.exec(`create table public.corrieron (cual text); create table public.t_todas (id int);
    grant insert, select on public.corrieron, public.t_todas to authenticated;`);
  for (const nombre of faltan) {
    await db.exec(`create function public.${nombre}() returns trigger language plpgsql as
        $f$ begin insert into public.corrieron values (tg_name); return new; end $f$;
      create trigger ${nombre} before insert on public.t_todas for each row execute function public.${nombre}();`);
  }
  // Como las deja Supabase al nacer.
  for (const nombre of nombres) await db.exec(`grant execute on function public.${nombre}() to anon, authenticated`);
  return faltan;
}

async function preparar() {
  // Lo que a la base de solicitudes le falta de mensajes, ventas, reseñas y enlaces.
  await db.exec(`
    create type public.sale_status as enum ('pending_confirmation', 'completed', 'cancelled', 'expired', 'disputed');
    create type public.review_type as enum ('buyer_to_seller', 'seller_to_buyer');
    alter table public.messages add column clave_idempotencia uuid, add column message_type text not null default 'user_text',
      add column sale_confirmation_id uuid, add column intent_status text, add column intent_snapshot jsonb;
    alter table public.sale_confirmations add column product_id uuid, add column status public.sale_status,
      add column modo_cobro text default 'directo', add column created_at timestamptz default now(), add column updated_at timestamptz;
    alter table public.reviews add column origen text default 'venta', add column review_type public.review_type,
      add column sale_confirmation_id uuid;
    create table public.clics_enlaces_negocio (id bigint generated always as identity, vendedor_id uuid);
    alter table public.clics_enlaces_negocio enable row level security;
    alter table public.messages enable row level security;
    alter table public.reviews enable row level security;
    grant select on public.clics_enlaces_negocio, public.sale_confirmations, public.reviews to anon, authenticated;
    grant insert on public.messages, public.reviews to anon, authenticated;
    create policy "Participants can send messages" on public.messages for insert to authenticated with check (false);
    create policy "Participants can create reviews on completed sales" on public.reviews for insert to authenticated with check (false);
  `);
  const venta = "20261023010000_venta_chat_y_resenas_local";
  await db.exec(await politica(venta, /ALTER POLICY "Participants can send messages"[^;]*;/));
  await db.exec(await politica(venta, /ALTER POLICY "Participants can create reviews on completed sales"[^;]*;/));
  await db.exec(await politica("20261108120000_enlaces_de_contacto_del_negocio", /CREATE POLICY clics_enlaces_negocio_vendedor_lee_los_suyos[^;]*;/));

  for (const [n, quien] of [ANA, BETO, CARO, SUSPENDIDA, BLOQUEADA].entries()) {
    await db.query("insert into auth.users (id) values ($1)", [quien]);
    await db.query(`insert into public.profiles (id, nombre, username, is_hidden) values ($1, $2, $3, $4)`,
      [quien, `P${n}`, `persona${n}`, quien === SUSPENDIDA]);
  }
  await db.exec(`
    insert into public.user_blocks (blocker_id, blocked_id) values ('${BETO}', '${BLOQUEADA}');
    insert into public.chats (id, comprador_id, vendedor_id) values ('${CHAT}', '${ANA}', '${BETO}'), ('${id(21)}', '${SUSPENDIDA}', '${BETO}');
    insert into public.products_services (id, creador_id) values ('${SILLA}', '${BETO}'), ('${MESA}', '${BETO}');
    insert into public.sale_confirmations (id, buyer_id, seller_id, product_id, status) values
      ('${HECHA}', '${ANA}', '${BETO}', '${SILLA}', 'completed'), ('${PENDIENTE}', '${ANA}', '${BETO}', '${SILLA}', 'pending_confirmation'),
      ('${CON_BLOQUEADA}', '${BLOQUEADA}', '${BETO}', '${SILLA}', 'completed');
    insert into public.clics_enlaces_negocio (vendedor_id) values ('${BETO}'), ('${BETO}'), ('${CARO}');
    insert into public.categories (id) values ('${id(60)}'), ('${id(61)}');
    insert into public.purchase_requests (id, buyer_id, title, status, ubicacion_geo, expires_at) values
      ('${ABIERTA}', '${ANA}', 'Busco silla', 'open', point(-98.2, 19.04)::public.geography, now() + interval '3 days'),
      ('${CERRADA}', '${ANA}', 'Busco mesa', 'closed', point(-98.2, 19.04)::public.geography, now() + interval '3 days'),
      ('${VENCIDA}', '${ANA}', 'Busco cama', 'open', point(-98.2, 19.04)::public.geography, now() + interval '3 days'),
      ('${DE_BETO}', '${BETO}', 'Busco foco', 'open', point(-98.2, 19.04)::public.geography, now() + interval '3 days');
    update public.purchase_requests set created_at = now() - interval '4 days', expires_at = now() - interval '1 day' where id = '${VENCIDA}';
    insert into public.purchase_request_categories (request_id, categoria_id) select r, '${id(60)}' from unnest(array['${ABIERTA}', '${CERRADA}', '${DE_BETO}']::uuid[]) r;
    insert into public.request_responses (request_id, seller_id, message_offer) values
      ('${ABIERTA}', '${BETO}', 'La tengo'), ('${CERRADA}', '${CARO}', 'Yo también'), ('${DE_BETO}', '${CARO}', 'Van tres');
  `);

  // Las funciones, como las dejó su última migración. Las que ya trae la base salen de las mismas.
  for (const nombre of SIN_RUTA) {
    const migracion = escriben.get(`public.${nombre}`);
    assert.ok(migracion, `ninguna migración escribe ${nombre}`);
    if (nombre === "check_max_3_categories") {
      // Su migración la nombra también en un comentario.
      await db.exec(await politica(migracion, /^CREATE OR REPLACE FUNCTION check_max_3_categories\(\)\n[\s\S]*?LANGUAGE plpgsql;/m));
    } else if (nombre === "expire_stale_confirmations") {
      await db.exec("create table public.ordenes_pago (sale_confirmation_id uuid, estado text)");
      await db.exec(await politica(migracion, /^CREATE OR REPLACE FUNCTION expire_stale_confirmations\(\)[\s\S]*?LANGUAGE plpgsql;/m));
    } else if (nombre === "loyalty_nombre_corto" || nombre === "generate_product_slug" || nombre.startsWith("apple") || nombre.startsWith("loyalty")) {
      await db.exec(funcionDe(migracion, `public.${nombre}`));
    } else {
      await db.exec(await politica(migracion, new RegExp(String.raw`^CREATE OR REPLACE FUNCTION ${nombre}\(\)[\s\S]*?LANGUAGE plpgsql;`, "m")));
    }
  }
}

/** Corre algo como esa persona y lo deshace: las filas que tocó o leyó, o el código del error. */
async function como(quien: string | null, sql: string): Promise<unknown> {
  await db.exec("begin");
  try {
    await db.query("select set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', $2, true)",
      [quien ? JSON.stringify({ sub: quien, role: "authenticated" }) : "", quien ?? ""]);
    await db.exec(`set local role ${quien ? "authenticated" : "anon"}`);
    const { rows, affectedRows } = await db.query(sql);
    return rows.length > 0 ? rows : affectedRows ?? 0;
  } catch (error) {
    return (error as { code?: string }).code;
  } finally {
    await db.exec("rollback");
  }
}

const mensaje = (autor: string, campos = "", valores = "", chat = CHAT) =>
  `insert into public.messages (id, chat_id, autor_id, texto${campos}) values (gen_random_uuid(), '${chat}', '${autor}', 'Hola'${valores})`;
const resena = (de: string, a: string, tipo: string, venta = HECHA, producto = SILLA) =>
  `insert into public.reviews (id, product_id, reviewer_id, reviewed_id, review_type, sale_confirmation_id)
   values (gen_random_uuid(), '${producto}', '${de}', '${a}', '${tipo}', '${venta}')`;
const solicitud = (dueno: string) =>
  `insert into public.purchase_requests (buyer_id, title, ubicacion_geo, expires_at)
   values ('${dueno}', 'Busco lona', point(-98.2, 19.04)::public.geography, now() + interval '3 days')`;
const oferta = (en: string, de: string) => `insert into public.request_responses (request_id, seller_id, message_offer) values ('${en}', '${de}', 'Ofrezco')`;

/** Lo que intenta cada persona, por regla. `yo` es quien lo intenta. */
const INTENTOS: Record<string, (yo: string) => string[]> = {
  "clics: leer": () => ["select vendedor_id from public.clics_enlaces_negocio order by id"],
  "mensajes: escribir": (yo) => [
    mensaje(yo), mensaje(BETO), mensaje(yo, "", "", id(21)), mensaje(yo, ", message_type", ", 'sale_confirmed'"),
    mensaje(yo, ", clave_idempotencia", `, '${id(99)}'`), mensaje(yo, ", sale_confirmation_id", `, '${HECHA}'`),
    mensaje(yo, ", intent_status", ", 'pending'"), mensaje(yo, ", intent_snapshot", ", '{}'"),
  ],
  "categorías: borrar": () => ["delete from public.purchase_request_categories"],
  "categorías: escribir": () => [ABIERTA, CERRADA, DE_BETO].map((s) => `insert into public.purchase_request_categories (request_id, categoria_id) values ('${s}', '${id(61)}')`),
  "categorías: leer": () => ["select request_id from public.purchase_request_categories order by request_id"],
  "solicitudes: borrar": () => ["delete from public.purchase_requests"],
  "solicitudes: escribir": (yo) => [solicitud(yo), solicitud(ANA)],
  "solicitudes: cambiar": (yo) => ["update public.purchase_requests set title = 'Otra cosa'", `update public.purchase_requests set title = 'x' where buyer_id <> '${yo}'`],
  "ofertas: borrar": () => ["delete from public.request_responses"],
  "ofertas: escribir": (yo) => [ABIERTA, CERRADA, VENCIDA, DE_BETO].flatMap((s) => [oferta(s, yo), oferta(s, id(3))]),
  "ofertas: cambiar": () => [ABIERTA, CERRADA, DE_BETO].map((s) => `update public.request_responses set message_offer = 'Mejor' where request_id = '${s}'`),
  "reseñas: escribir": (yo) => [
    resena(yo, BETO, "buyer_to_seller"), resena(yo, ANA, "seller_to_buyer"), resena(yo, ANA, "buyer_to_seller"),
    resena(ANA, BETO, "buyer_to_seller"), resena(yo, BETO, "buyer_to_seller", PENDIENTE), resena(yo, BETO, "buyer_to_seller", HECHA, MESA),
    resena(yo, BETO, "buyer_to_seller", CON_BLOQUEADA),
  ],
};

async function loQuePasa(): Promise<Record<string, Record<string, unknown[]>>> {
  const todo: Record<string, Record<string, unknown[]>> = {};
  for (const [regla, intentos] of Object.entries(INTENTOS)) {
    const porPersona: Record<string, unknown[]> = {};
    for (const [nombre, quien] of Object.entries(PERSONAS)) {
      porPersona[nombre] = [];
      for (const sql of intentos(quien ?? id(0))) porPersona[nombre].push(await como(quien, sql));
    }
    todo[regla] = porPersona;
  }
  return todo;
}

const reglas = async () => (await db.query<{ r: string; e: string }>(
  `select tablename || '.' || policyname || ' ' || cmd || ' ' || roles::text as r, coalesce(qual, '-') || ' | ' || coalesce(with_check, '-') as e
     from pg_policies where schemaname = 'public' order by 1`)).rows;

let DISPARADOR: string[], SUELTAS: string[], fotoDeAntes: string[];
let reglasDeAntes: Awaited<ReturnType<typeof reglas>>;
let pasaAntes: Awaited<ReturnType<typeof loQuePasa>>;
before(async () => {
  db = await crearBaseSolicitudes();
  await preparar();
  DISPARADOR = await deDisparador();
  SUELTAS = await lasDemas();
  fotoDeAntes = await foto(db);
  reglasDeAntes = await reglas();
  pasaAntes = await loQuePasa();
});

test("la prueba distingue: cada regla deja pasar a alguien y frena a alguien", () => {
  // 23505: la regla lo dejó pasar, y ya había una igual.
  const pasa = (r: unknown) => Array.isArray(r) || (typeof r === "number" && r > 0) || r === "23505";
  for (const [regla, porPersona] of Object.entries(pasaAntes)) {
    const todos = Object.values(porPersona).flat();
    // Una regla de lectura no frena: a cada quien le enseña lo suyo.
    if (regla.endsWith("leer")) assert.notDeepEqual(porPersona.compra, porPersona.ajena, regla);
    else assert.ok(todos.some(pasa) && !todos.every(pasa), regla);
    assert.deepEqual(todos.filter((r) => typeof r === "string" && !["42501", "23505"].includes(r)), [], `${regla}: un error que no es de permiso`);
  }
  // Lo que importa de cada una, dicho con nombre.
  assert.deepEqual(pasaAntes["mensajes: escribir"]?.compra, [1, "42501", "42501", "42501", "42501", "42501", "42501", "42501"]);
  assert.equal(pasaAntes["mensajes: escribir"]?.suspendida?.[2], "42501");
  assert.deepEqual(pasaAntes["reseñas: escribir"]?.compra?.slice(0, 2), [1, "42501"]);
  assert.equal(pasaAntes["reseñas: escribir"]?.vende?.[1], 1);
  assert.equal(pasaAntes["reseñas: escribir"]?.bloqueada?.at(-1), "42501");
  assert.deepEqual(pasaAntes["solicitudes: borrar"], { nadie: ["42501"], compra: [3], vende: [1], ajena: [0], suspendida: [0], bloqueada: [0] });
});

test("se aplica dos veces y nadie ve ni puede hacer algo distinto", async () => {
  await aplicar(db, MIGRACION);
  const deUna = [await foto(db), await reglas()];
  await aplicar(db, MIGRACION);
  assert.deepEqual([await foto(db), await reglas()], deUna);
  assert.deepEqual(await loQuePasa(), pasaAntes);
  // Las mismas reglas, con su nombre, su orden y sus roles.
  assert.deepEqual((await reglas()).map(({ r }) => r), reglasDeAntes.map(({ r }) => r));
});

test("ninguna de las once reglas vuelve a preguntar quién es por cada fila", async () => {
  const cambiaron = (await reglas()).filter(({ e }, i) => e !== reglasDeAntes[i]?.e);
  assert.equal(cambiaron.length, 11);
  for (const [i, { r, e }] of (await reglas()).entries()) {
    if (!cambiaron.some((c) => c.r === r)) continue;
    assert.doesNotMatch(e.replaceAll("( SELECT auth.uid() AS uid)", ""), /auth\.uid\(\)/, r);
    assert.equal(e.replaceAll("( SELECT auth.uid() AS uid)", "auth.uid()"), reglasDeAntes[i]?.e, r);
  }
});

test("las doce funciones tienen su ruta fija y siguen haciendo lo suyo con cualquier otra", async () => {
  const { rows } = await db.query<{ n: string; c: string }>(
    "select proname as n, array_to_string(proconfig, ';') as c from pg_proc where pronamespace = 'public'::regnamespace and proname = any($1) order by 1", [SIN_RUTA]);
  assert.deepEqual(rows, SIN_RUTA.map((n) => ({
    n, c: ["check_max_3_categories", "expire_stale_confirmations"].includes(n) ? "search_path=public, pg_temp" : 'search_path=""',
  })));
  await sinDejarHuella(db, async () => {
    // Una tabla por disparador, y la sesión con la ruta en otro lado.
    await db.exec(`
      create table public.product_categories (product_id uuid);
      create table public.apple_device_registrations (pass_id int, device_library_identifier text, created_at timestamptz default now());
      create table public.t_slug (titulo text, slug text);
      create table public.t_venta (initiated_by int, buyer_id int, seller_id int, buyer_confirmed boolean, buyer_confirmed_at timestamptz,
        seller_confirmed boolean, seller_confirmed_at timestamptz);
      create table public.t_fecha (id int, is_frozen boolean, updated_at timestamptz);
      create table public.t_version (id int);
      create table public.t_bitacora (id int, actor_id int, action text, report_id int, created_at timestamptz default now(),
        authority_notified_at timestamptz, authority_notification_reference text);
      create trigger a before insert on public.product_categories for each row execute function public.check_max_3_categories();
      create trigger a before insert on public.apple_device_registrations for each row execute function public.apple_registros_tope();
      create trigger a before insert on public.t_slug for each row execute function public.generate_product_slug();
      create trigger a before insert on public.t_venta for each row execute function public.auto_confirm_initiator();
      create trigger a before update on public.t_fecha for each row execute function public.handle_updated_at();
      create trigger b before update on public.t_fecha for each row execute function public.prevent_frozen_update();
      create trigger a before update on public.t_version for each row execute function public.loyalty_versiones_inmutables();
      create trigger a before delete on public.t_bitacora for each row execute function public.block_critical_reports_delete();
      create trigger b before update on public.t_bitacora for each row execute function public.protect_critical_reports_audit_trail();
      insert into public.t_fecha values (1, false, '2020-01-01'), (2, true, '2020-01-01');
      insert into public.t_version values (1);
      insert into public.t_bitacora (id, report_id) values (1, 1);
      grant all on public.product_categories, public.apple_device_registrations, public.t_slug, public.t_venta, public.t_fecha,
        public.t_version, public.t_bitacora to authenticated;
      set local role authenticated;
      set local search_path = pg_catalog;`);
    const uno = async (sql: string) => (await db.query<Record<string, unknown>>(sql)).rows[0];
    const falla = async (sql: string, motivo: RegExp) => {
      await db.exec("savepoint s");
      await assert.rejects(db.query(sql), motivo);
      await db.exec("rollback to savepoint s");
    };
    assert.match(String((await uno("insert into public.t_slug (titulo) values ('Sillón Ñandú 3 pzas') returning slug"))?.slug), /^sillon-nandu-3-pzas-[0-9a-f]{6}$/);
    assert.equal((await uno("insert into public.t_venta (initiated_by, buyer_id, seller_id) values (1, 1, 2) returning buyer_confirmed"))?.buyer_confirmed, true);
    assert.equal((await uno("update public.t_fecha set id = 1 where id = 1 returning updated_at > '2026-01-01' as hoy"))?.hoy, true);
    await falla("update public.t_fecha set id = 2 where id = 2", /frozen/);
    await falla("update public.t_version set id = 2", /inmutables/);
    await falla("delete from public.t_bitacora", /cannot be deleted/);
    await falla("update public.t_bitacora set report_id = 2", /immutable/);
    await db.exec(`insert into public.product_categories select '${SILLA}' from generate_series(1, 3)`);
    await falla(`insert into public.product_categories values ('${SILLA}')`, /Max 3/);
    for (let n = 1; n <= 7; n++) {
      await db.exec(`insert into public.apple_device_registrations values (1, 'aparato-${n}', now() + interval '${n} minutes')`);
    }
    assert.equal((await uno("select count(*)::int as n from public.apple_device_registrations"))?.n, 5);
    await db.exec("reset role");
    assert.equal((await uno("select public.loyalty_nombre_corto('  María José ') as n"))?.n, "María");
    await db.exec(`update public.sale_confirmations set created_at = now() - interval '4 days'`);
    assert.equal((await uno("select public.expire_stale_confirmations() as n"))?.n, 1);
    // La bitácora de verdad tampoco se edita.
    await db.exec("insert into public.audit_log (actor_id, action) values (null, 'prueba')");
    await falla("update public.audit_log set action = 'otra'", /immutable/);
  });
});

test("nadie pide por su nombre una función de disparador, y con el rol de la app siguen corriendo todas", async () => {
  assert.equal(DISPARADOR.length, 35);
  assert.equal(new Set(DISPARADOR).size, 35);
  assert.ok(SUELTAS.length > 15, String(SUELTAS.length));
  await sinDejarHuella(db, async () => {
    const { rows: pueden } = await db.query(
      `select proname from pg_proc p, unnest(array['anon', 'authenticated']) r where pronamespace = 'public'::regnamespace
          and proname = any($1) and has_function_privilege(r, p.oid, 'EXECUTE')`, [DISPARADOR]);
    assert.deepEqual(pueden, []);
    await db.exec("set local role authenticated; insert into public.t_todas values (1)");
    const { rows } = await db.query<{ cual: string }>("select cual from public.corrieron order by 1");
    assert.deepEqual(rows.map(({ cual }) => cual), [...SUELTAS].sort());
  });
});

/** Aplicarla sobre otra cosa se detiene con ese motivo. */
const seDetiene = (etiqueta: string, cambio: string, motivo: RegExp) => sinDejarHuella(db, async () => {
  await db.exec(cambio);
  await assert.rejects(async () => db.exec(await bloque(MIGRACION, etiqueta)), motivo);
});

test("la que protege los reportes críticos vale también sin sus comentarios, como está en producción", async () => {
  const nombre = "protect_critical_reports_audit_trail";
  const delRepo = await politica(escriben.get(`public.${nombre}`) as string, new RegExp(String.raw`^CREATE OR REPLACE FUNCTION ${nombre}\(\)[\s\S]*?LANGUAGE plpgsql;`, "m"));
  await sinDejarHuella(db, async () => {
    await db.exec(delRepo.replace(/^ *--.*\n/gm, ""));
    const { rows } = await db.query<{ h: string }>("select md5(replace(prosrc, chr(13), '')) as h from pg_proc where proname = $1", [nombre]);
    assert.equal(rows[0]?.h, "d9c2c81a33b9f6468a14c44ee5d47f04");
    await db.exec(await bloque(MIGRACION, "rutas"));
  });
});

test("no toca una función ni una regla que no sea la revisada", async () => {
  await seDetiene("rutas", `create or replace function public.handle_updated_at() returns trigger language plpgsql as $f$ begin return new; end $f$`,
    /handle_updated_at\(\) no es el revisado/);
  await seDetiene("reglas", `alter policy purchase_requests_insert on public.purchase_requests with check (true)`, /purchase_requests_insert.*no es la revisada/);
  await seDetiene("reglas", `alter policy prc_delete on public.purchase_request_categories using (false)`, /purchase_request_categories.*no es la revisada/);
});

test("el regreso deja todo como estaba, y se puede correr dos veces", async () => {
  await aplicar(db, MIGRACION);
  await db.query("insert into supabase_migrations.schema_migrations (version) values ($1)", [NOMBRE.slice(0, 14)]);
  for (let i = 0; i < 2; i++) await revertir(db, REGRESO);
  assert.deepEqual(await reglas(), reglasDeAntes);
  const sinPermisos = (f: string[]) => f.map((x) => x.split(" | ").slice(0, 3).join(" | "));
  assert.deepEqual(sinPermisos(await foto(db)), sinPermisos(fotoDeAntes));
  const { rows } = await db.query(`select count(*)::int as n from pg_proc p, unnest(array['anon', 'authenticated']) r
    where pronamespace = 'public'::regnamespace and proname = any($1) and has_function_privilege(r, p.oid, 'EXECUTE')`, [DISPARADOR]);
  assert.deepEqual(rows, [{ n: 70 }]);
  assert.deepEqual((await db.query("select version from supabase_migrations.schema_migrations where version = $1", [NOMBRE.slice(0, 14)])).rows, []);
  assert.deepEqual(await loQuePasa(), pasaAntes);
});
