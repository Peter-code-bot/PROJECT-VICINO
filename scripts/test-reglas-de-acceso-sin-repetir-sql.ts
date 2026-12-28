/**
 * 20261231005600: una sola regla de acceso por acción y por rol en trece tablas. En PGlite: sin red, cuentas ni llaves reales.
 *
 * Las reglas de antes son las del repo, aplicadas en orden desde sus migraciones. Los permisos de tabla van abiertos para todos: así
 * lo que decide es solo la regla. Cada persona lee e intenta agregar, cambiar y borrar en cada tabla, antes y después, y sale idéntico.
 *
 *   pnpm exec tsx scripts/test-reglas-de-acceso-sin-repetir-sql.ts
 */
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import test, { after, before } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { leerDelRepo } from "./lib/pglite-moderacion";
import { aplicar, revertir } from "./lib/probar-migracion";

const NOMBRE = "20261231005600_reglas_de_acceso_sin_repetir";
const MIGRACION = `supabase/migrations/${NOMBRE}.sql`;
const REGRESO = `docs/rollback/${NOMBRE}_rollback.sql`;

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [ANA, BETO, CARO, ADMIN, MODERA, OCULTA] = [1, 2, 3, 4, 5, 6].map(id) as [string, string, string, string, string, string];
const PERSONAS: Record<string, string | null> = { nadie: null, ana: ANA, beto: BETO, caro: CARO, admin: ADMIN, modera: MODERA, oculta: OCULTA };

interface Tabla {
  /** Sus columnas, sin el id. */
  columnas: string;
  /** Filas de varias personas: lo que va después de VALUES. */
  filas: string;
  /** Lo que se intenta agregar, con quien lo intenta. */
  agrega: (yo: string) => string[];
  /** Lo que se intenta cambiar en cada fila. */
  cambia: string[];
}
const verificacion = "user_id uuid, status public.verification_status";
const decidida = "(user_id, status)";
const TABLAS: Record<string, Tabla> = {
  user_roles: { columnas: "user_id uuid, role public.app_role", filas: `(user_id, role) values ('${ADMIN}', 'admin'), ('${MODERA}', 'moderator'), ('${ANA}', 'user')`,
    agrega: (yo) => [`(user_id, role) values ('${yo}', 'user')`, `(user_id, role) values ('${BETO}', 'moderator')`], cambia: ["role = 'user'", `user_id = '${CARO}'`] },
  categories: { columnas: "activo boolean", filas: "(activo) values (true), (false)", agrega: () => ["(activo) values (true)", "(activo) values (false)"], cambia: ["activo = not activo"] },
  coupons: { columnas: "vendedor_id uuid, activo boolean", filas: `(vendedor_id, activo) values ('${ANA}', true), ('${ANA}', false), ('${BETO}', false)`,
    agrega: (yo) => [`(vendedor_id, activo) values ('${yo}', false)`, `(vendedor_id, activo) values ('${CARO}', true)`], cambia: ["activo = not activo", `vendedor_id = '${CARO}'`] },
  disputes: { columnas: "reporter_id uuid, reported_id uuid, status text", filas: `(reporter_id, reported_id) values ('${ANA}', '${BETO}'), ('${CARO}', '${ANA}'), (null, '${BETO}')`,
    agrega: (yo) => [`(reporter_id, reported_id) values ('${yo}', '${BETO}')`], cambia: ["status = 'closed'"] },
  product_variants: { columnas: "producto_id uuid, nombre text", filas: `(producto_id) select id from public.products_services`,
    agrega: () => [20, 21, 22, 23].map((n) => `(producto_id) values ('${id(n)}')`), cambia: ["nombre = 'otra'", `producto_id = '${id(20)}'`] },
  service_availability: { columnas: "servicio_id uuid, dia int", filas: `(servicio_id) select id from public.products_services`,
    agrega: () => [20, 21, 22, 23].map((n) => `(servicio_id) values ('${id(n)}')`), cambia: ["dia = 3", `servicio_id = '${id(20)}'`] },
  purchase_requests: { columnas: "buyer_id uuid, status public.request_status",
    filas: `(id, buyer_id, status) values ('${id(30)}', '${ANA}', 'open'), ('${id(31)}', '${ANA}', 'closed'), ('${id(32)}', '${OCULTA}', 'open'), ('${id(33)}', '${OCULTA}', 'closed'), ('${id(34)}', '${ANA}', 'closed')`,
    agrega: (yo) => [`(buyer_id, status) values ('${yo}', 'open')`, `(buyer_id, status) values ('${CARO}', 'open')`], cambia: ["status = 'closed'"] },
  purchase_request_categories: { columnas: "request_id uuid", filas: "(request_id) select id from public.purchase_requests",
    agrega: () => [30, 31, 32].map((n) => `(request_id) values ('${id(n)}')`), cambia: [`request_id = '${id(30)}'`] },
  reports: { columnas: "reporter_id uuid, status text, target_type text, target_id uuid", filas: `(reporter_id) values ('${ANA}'), ('${BETO}'), (null)`,
    agrega: (yo) => [`(reporter_id) values ('${yo}')`, `(reporter_id) values ('${CARO}')`], cambia: ["status = 'x'"] },
  sale_confirmations: { columnas: "buyer_id uuid, seller_id uuid, initiated_by uuid, status text",
    filas: `(buyer_id, seller_id) values ('${ANA}', '${BETO}'), ('${BETO}', '${CARO}'), ('${CARO}', '${OCULTA}')`,
    agrega: (yo) => [`(buyer_id, seller_id, initiated_by) values ('${yo}', '${BETO}', '${yo}')`, `(buyer_id, seller_id, initiated_by) values ('${ANA}', '${BETO}', '${yo}')`],
    cambia: ["status = 'x'", `buyer_id = '${CARO}'`] },
  seller_verification: { columnas: verificacion, filas: `${decidida} values ('${ANA}', 'pending'), ('${BETO}', 'approved'), ('${ADMIN}', 'pending')`,
    agrega: (yo) => [`${decidida} values ('${yo}', 'pending')`, `${decidida} values ('${yo}', 'approved')`, `${decidida} values ('${CARO}', 'pending')`],
    cambia: ["status = 'pending'", "status = 'approved'", `user_id = '${CARO}'`] },
  trust_level_verification: { columnas: verificacion, filas: `${decidida} values ('${ANA}', 'pending'), ('${BETO}', 'approved'), ('${ADMIN}', 'pending')`,
    agrega: (yo) => [`${decidida} values ('${yo}', 'pending')`, `${decidida} values ('${CARO}', 'pending')`], cambia: ["status = 'pending'", `user_id = '${CARO}'`] },
  verification_consent: { columnas: "user_id uuid, tipo text", filas: `(user_id) values ('${ANA}'), ('${BETO}')`,
    agrega: (yo) => [`(user_id) values ('${yo}')`, `(user_id) values ('${CARO}')`], cambia: ["tipo = 'x'", `user_id = '${CARO}'`] },
};
const NOMBRES = Object.keys(TABLAS);

/** Cada CREATE, ALTER y DROP POLICY de esas tablas, en el orden de las migraciones anteriores a esta. */
async function reglasDelRepo(): Promise<string[]> {
  const archivos = readdirSync(new URL("../supabase/migrations/", import.meta.url)).filter((f) => f.endsWith(".sql") && f < NOMBRE).sort();
  const todas: string[] = [];
  for (const archivo of archivos) {
    const sql = (await leerDelRepo(`supabase/migrations/${archivo}`)).replace(/^\s*--.*$/gm, "").replace(/\s--\s.*$/gm, "");
    for (const [regla, , tabla] of sql.matchAll(/\b(create|drop|alter)\s+policy\s+(?:if\s+exists\s+)?(?:"[^"]+"|\w+)\s+on\s+([\w."]+)[^;]*;/gi)) {
      if (NOMBRES.includes((tabla as string).replaceAll('"', "").toLowerCase().replace(/^public\./, ""))) todas.push(regla);
    }
  }
  return todas;
}

let db: PGlite;
before(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create schema vicino_guard; create schema supabase_migrations;
    create table supabase_migrations.schema_migrations (version text primary key, name text);
    grant usage on schema public, auth, vicino_guard to anon, authenticated;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create type public.app_role as enum ('admin', 'moderator', 'user');
    create type public.listing_status as enum ('disponible', 'pausado', 'eliminado');
    create type public.request_status as enum ('open', 'closed');
    create function vicino_guard.puedo_ver_evento(uuid) returns boolean language sql as $$ select false $$;
    create type public.verification_status as enum ('pending', 'approved', 'rejected');
    create table public.profiles (id uuid primary key, is_hidden boolean not null default false);
    create table public.products_services (id uuid primary key, creador_id uuid, is_hidden boolean, estatus public.listing_status);
    create table public.request_responses (request_id uuid, seller_id uuid);
    -- Los nombran versiones anteriores de la regla de reportes.
    create table public.chats (id uuid, comprador_id uuid, vendedor_id uuid); create table public.messages (id uuid, chat_id uuid, autor_id uuid);
    grant select on public.profiles, public.products_services to anon, authenticated;`);
  for (const [nombre, { columnas }] of Object.entries(TABLAS)) {
    await db.exec(`create table public.${nombre} (id uuid primary key default gen_random_uuid(), n int generated always as identity, ${columnas});
      alter table public.${nombre} enable row level security; grant all on public.${nombre} to anon, authenticated;`);
  }
  await db.exec(`
    create function public.has_role(_user_id uuid, _role public.app_role) returns boolean language sql stable security definer set search_path = public as
      $$ select exists (select 1 from public.user_roles where user_id = _user_id and role = _role) $$;
    create function vicino_guard.cuenta_suspendida() returns boolean language sql stable security definer set search_path = public as
      $$ select coalesce((select is_hidden from public.profiles where id = auth.uid()), false) $$;
    create function vicino_guard.solicitudes_que_oferte() returns uuid[] language sql stable security definer set search_path = '' as
      $$ select coalesce(array_agg(o.request_id), '{}'::uuid[]) from public.request_responses o where o.seller_id = (select auth.uid()) $$;
    -- Quien no tiene sesion no las puede llamar: una regla suya que las nombre daria error.
    revoke all on function public.has_role(uuid, public.app_role), vicino_guard.solicitudes_que_oferte() from public, anon;
    grant execute on function public.has_role(uuid, public.app_role), vicino_guard.solicitudes_que_oferte() to authenticated;
    insert into public.profiles (id, is_hidden) select ('00000000-0000-4000-8000-' || lpad(g::text, 12, '0'))::uuid, g = 6 from generate_series(1, 6) g;
    insert into public.products_services values ('${id(20)}', '${ANA}', false, 'disponible'), ('${id(21)}', '${ANA}', false, 'pausado'),
      ('${id(22)}', '${BETO}', true, 'disponible'), ('${id(23)}', '${ADMIN}', false, 'disponible');
    insert into public.request_responses values ('${id(31)}', '${BETO}'), ('${id(33)}', '${BETO}'), ('${id(32)}', '${CARO}');`);
  for (const [nombre, { filas }] of Object.entries(TABLAS)) await db.exec(`insert into public.${nombre} ${filas}`);
  for (const regla of await reglasDelRepo()) await db.exec(regla);
  // 20261231002600 le cambia la forma con un EXECUTE, que no sale en la lista de arriba.
  await db.exec(`alter policy prc_select on public.purchase_request_categories using (exists (select 1 from public.purchase_requests pr
    where pr.id = purchase_request_categories.request_id and (pr.status = 'open'::public.request_status or pr.buyer_id = (select auth.uid()))))`);
});
after(() => db.close());

/** Corre algo como esa persona y lo deshace: las filas que leyó o tocó, o el código del error. */
async function como(quien: string | null, sql: string): Promise<unknown> {
  await db.exec("begin");
  try {
    await db.query("select set_config('request.jwt.claim.sub', $1, true)", [quien ?? ""]);
    await db.exec(`set local role ${quien ? "authenticated" : "anon"}`);
    const { rows, affectedRows } = await db.query<{ n: number }>(sql);
    return rows.length > 0 ? rows.map(({ n }) => n) : affectedRows ?? 0;
  } catch (error) {
    return (error as { code?: string }).code;
  } finally {
    await db.exec("rollback");
  }
}

type LoQuePasa = Record<string, Record<string, Record<string, unknown>>>;
async function loQuePasa(): Promise<LoQuePasa> {
  const todo: LoQuePasa = {};
  for (const [tabla, { agrega, cambia }] of Object.entries(TABLAS)) {
    const filas = (await db.query<{ n: number }>(`select n from public.${tabla} order by n`)).rows.map(({ n }) => n);
    todo[tabla] = {};
    for (const [persona, quien] of Object.entries(PERSONAS)) {
      const hace: Record<string, unknown> = { lee: await como(quien, `select n from public.${tabla} order by n`) };
      for (const [i, valores] of agrega(quien ?? id(0)).entries()) {
        hace[`agrega ${i}`] = await como(quien, `insert into public.${tabla} ${valores}`);
        // Pidiendo de vuelta la fila, como lo hace la app: ahí cuenta también la regla de lectura.
        hace[`agrega ${i} y la lee`] = await como(quien, `with x as (insert into public.${tabla} ${valores} returning n) select 1 as n from x`);
      }
      // Fila por fila: si una no se puede, el error no tapa a las demás.
      for (const n of filas) {
        for (const cambio of cambia) hace[`cambia ${n}: ${cambio}`] = await como(quien, `update public.${tabla} set ${cambio} where n = ${n}`);
        hace[`borra ${n}`] = await como(quien, `delete from public.${tabla} where n = ${n}`);
      }
      // Sin buscar por una columna, la regla de lectura no entra.
      for (const cambio of cambia) hace[`cambia todas: ${cambio}`] = await como(quien, `update public.${tabla} set ${cambio}`);
      hace["borra todas"] = await como(quien, `delete from public.${tabla}`);
      todo[tabla][persona] = hace;
    }
  }
  return todo;
}

/** Las acciones que un rol tiene repetidas, como las cuenta el revisor de Supabase. */
const repetidas = async (): Promise<string[]> => (await db.query<{ r: string }>(`
  select p.tablename || ' ' || a.accion || ' ' || r.rol as r
    from pg_policies p, unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE']) a(accion), unnest(array['anon', 'authenticated']) r(rol)
   where p.schemaname = 'public' and p.permissive = 'PERMISSIVE' and p.cmd in (a.accion, 'ALL') and p.roles && array['public', r.rol]::name[]
   group by 1 having count(*) > 1 order by 1`)).rows.map(({ r }) => r);
const reglas = async () => (await db.query("select tablename, policyname, cmd, roles::text, permissive, qual, with_check from pg_policies where schemaname = 'public' order by 1, 2")).rows;

let pasaAntes: LoQuePasa;
let reglasDeAntes: unknown[];

test("antes: las trece tablas repiten alguna, y la prueba distingue a quién deja y a quién no", async () => {
  const tablas = new Set((await repetidas()).map((r) => r.split(" ")[0]));
  assert.deepEqual([...tablas].sort(), [...NOMBRES].sort());
  reglasDeAntes = await reglas();
  pasaAntes = await loQuePasa();
  const codigos = new Set(Object.values(pasaAntes).flatMap((t) => Object.values(t).flatMap((p) => Object.values(p))).filter((x) => typeof x === "string"));
  assert.deepEqual([...codigos], ["42501"], "ningún error que no sea de permiso");
  for (const [tabla, personas] of Object.entries(pasaAntes)) {
    assert.ok(new Set(Object.values(personas).map((p) => JSON.stringify(p))).size > 1, `${tabla}: a todos les pasa lo mismo`);
  }
  // Lo que importa de cada una, dicho con nombre.
  const lee = (tabla: string) => Object.fromEntries(Object.entries(pasaAntes[tabla]!).map(([persona, hace]) => [persona, hace.lee]));
  assert.deepEqual(lee("categories"), { nadie: [1], ana: [1], beto: [1], caro: [1], admin: [1, 2], modera: [1], oculta: [1] });
  assert.deepEqual(lee("purchase_requests"), { nadie: [1], ana: [1, 2, 5], beto: [1, 2], caro: [1], admin: [1], modera: [1], oculta: [1, 3, 4] });
  assert.deepEqual(lee("reports"), { nadie: 0, ana: [1], beto: [2], caro: 0, admin: [1, 2, 3], modera: [1, 2, 3], oculta: 0 });
  assert.equal(pasaAntes.seller_verification!.admin!["cambia 1: status = 'approved'"], "42501", "ni el admin por la tabla");
});

test("después: ninguna repite, y cada persona ve y puede lo mismo; otra vez, igual", async () => {
  await aplicar(db, MIGRACION);
  assert.deepEqual(await repetidas(), []);
  const pasa = await loQuePasa();
  for (const tabla of NOMBRES) assert.deepEqual(pasa[tabla], pasaAntes[tabla], tabla);
  const puestas = await reglas();
  await aplicar(db, MIGRACION);
  assert.deepEqual(await reglas(), puestas);
});

test("el regreso las deja como estaban, letra por letra, y se puede repetir", async () => {
  await db.query("insert into supabase_migrations.schema_migrations (version) values ($1)", [NOMBRE.slice(0, 14)]);
  for (let i = 0; i < 2; i++) {
    await revertir(db, REGRESO);
    assert.deepEqual(await reglas(), reglasDeAntes);
  }
  assert.deepEqual(await loQuePasa(), pasaAntes);
  assert.deepEqual((await db.query("select version from supabase_migrations.schema_migrations")).rows, []);
});

test("la regla del admin sobre los roles puede repetir su condición al escribir, como en la base: vale lo mismo", async () => {
  await db.exec(`alter policy "Admin can manage roles" on public.user_roles with check (public.has_role((select auth.uid()), 'admin'::public.app_role))`);
  assert.deepEqual(await loQuePasa(), pasaAntes);
  await aplicar(db, MIGRACION);
  assert.deepEqual(await repetidas(), []);
  assert.deepEqual(await loQuePasa(), pasaAntes);
  await revertir(db, REGRESO);
  assert.deepEqual(await reglas(), reglasDeAntes);
});

test("si una regla es otra, dice en qué tabla y no cambia nada, al aplicar y al regresar", async () => {
  await db.exec(`alter policy "Sellers can manage own coupons" on public.coupons using (activo)`);
  const puestas = await reglas();
  await assert.rejects(aplicar(db, MIGRACION), /no son las revisadas en coupons \(\w+\)\. No se cambia nada/);
  await assert.rejects(revertir(db, REGRESO), /en coupons \(\w+\)\. No se revierte nada/);
  await db.exec("rollback");
  assert.deepEqual(await reglas(), puestas);
});
