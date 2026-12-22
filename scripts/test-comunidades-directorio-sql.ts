/**
 * Comunidades, fase 2: directorio de comercios (20261217110000), con las funciones REALES de comunidades cargadas en
 * PGlite (scripts/lib/pglite-comunidades.ts) mas la migracion de organizadores (20261214120000) y la del directorio.
 *
 * El arnes trae products_services reducida a lo que toca el borrado de cuenta. Aqui se le agregan las columnas que
 * lee la vista previa de productos, su RLS con la policy de produccion (block_aware_products_select) y sus grants
 * por columna, y product_categories y categories con sus policies: productos_de_comercios es SECURITY INVOKER y la
 * prueba tiene que pasar por esa RLS de verdad.
 *
 * Correr: pnpm exec tsx --test scripts/test-comunidades-directorio-sql.ts
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  bloquear,
  comoUsuario,
  crearBaseConOrganizadores,
  darRol,
  esperaError,
  nuevaComunidad,
  nuevoMiembro,
  nuevoPerfil,
} from "./lib/pglite-comunidades";
import { acentuar } from "../apps/web/lib/comunidades/errores";

const MIGRACION = "supabase/migrations/20261217110000_comunidades_directorio.sql";
const ROLLBACK = "docs/rollback/20261217110000_comunidades_directorio_rollback.sql";

interface Comercio {
  user_id: string;
  nombre: string;
  nombre_orden: string;
  foto: string | null;
  categoria_negocio: string | null;
  trust_level: string | null;
}
interface Estado { total: number; aparezco: boolean; puedo_aparecer: boolean }
interface Producto {
  id: string; creador_id: string; titulo: string; precio: string | null; modo_precio: string;
  imagen_principal: string | null; categoria: string; categoria_slug: string | null; slug: string | null;
}

// Mensajes exactos de la base.
const SIN_SESION = /^Necesitas iniciar sesion\.$/;
const FALTAN_DATOS = /^Faltan datos\.$/;
const SUSPENDIDA = /^Tu cuenta esta suspendida\.$/;
const NO_DISPONIBLE = /^Esa comunidad no esta disponible\.$/;
const SOLO_MIEMBROS_LEEN = /^Unete a la comunidad para ver sus comercios\.$/;
const SOLO_MIEMBROS_APARECEN = /^Unete a la comunidad para aparecer en su directorio\.$/;
const SIN_MODO_VENDEDOR = /^Activa tu modo vendedor para aparecer en el directorio\.$/;
const SIN_PERMISO = /permission denied/;

/** Lo que la vista previa de productos necesita y el arnes no trae (DDL de produccion, reducido). */
const SQL_MARKETPLACE = String.raw`
alter table public.profiles add column if not exists categoria_negocio text;

create type public.listing_status as enum ('disponible', 'pausado', 'vendido', 'eliminado');
alter table public.products_services
  add column titulo           text not null default 'Producto',
  add column precio           numeric,
  add column modo_precio      text not null default 'precio',
  add column imagen_principal text,
  add column categoria        text not null default 'otros',
  add column slug             text,
  add column estatus          public.listing_status default 'disponible',
  add column is_hidden        boolean not null default false,
  add column created_at       timestamptz default now();
alter table public.products_services enable row level security;
revoke all on public.products_services from public, anon, authenticated;
grant select (id, creador_id, titulo, precio, modo_precio, imagen_principal, categoria, slug, estatus, is_hidden,
              created_at)
  on public.products_services to anon, authenticated;
create policy block_aware_products_select on public.products_services for select using (
  ((select auth.uid()) = creador_id)
  or public.has_role((select auth.uid()), 'admin'::public.app_role)
  or public.has_role((select auth.uid()), 'moderator'::public.app_role)
  or (((select auth.uid()) is null) and estatus = 'disponible'::public.listing_status and is_hidden = false
      and exists (select 1 from public.profiles pr where pr.id = products_services.creador_id and pr.is_hidden = false))
  or (((select auth.uid()) is not null) and estatus = 'disponible'::public.listing_status and is_hidden = false
      and not (creador_id = any ((select vicino_guard.bloqueados_conmigo())::uuid[]))
      and exists (select 1 from public.profiles pr where pr.id = products_services.creador_id and pr.is_hidden = false))
);
-- La policy lee profiles como quien llama: en produccion profiles se lee por RLS; aqui basta un SELECT simple.
grant select (id, is_hidden) on public.profiles to anon, authenticated;
create policy profiles_lectura_para_productos on public.profiles for select to anon, authenticated using (true);

create table public.categories (
  id     uuid primary key default gen_random_uuid(),
  nombre text not null,
  slug   text not null,
  activo boolean default true
);
alter table public.categories enable row level security;
revoke all on public.categories from public, anon, authenticated;
grant select on public.categories to anon, authenticated;
create policy "Anyone can view active categories" on public.categories for select using (activo = true);

create table public.product_categories (
  product_id   uuid not null,
  categoria_id uuid not null,
  is_primary   boolean not null default false,
  created_at   timestamptz default now(),
  primary key (product_id, categoria_id)
);
alter table public.product_categories enable row level security;
revoke all on public.product_categories from public, anon, authenticated;
grant select on public.product_categories to anon, authenticated;
create policy "product_categories select ownership aware" on public.product_categories for select using (
  exists (select 1 from public.products_services ps
           where ps.id = product_categories.product_id
             and (ps.estatus = 'disponible'::public.listing_status or ps.creador_id = (select auth.uid()))));
`;

let db: PGlite;
let migracion: string;

async function aplicarMigracion(base: PGlite): Promise<void> {
  await base.transaction(async (tx) => {
    await tx.exec(migracion);
  });
}

async function nuevaBase(): Promise<PGlite> {
  const base = await crearBaseConOrganizadores();
  try {
    await base.exec(SQL_MARKETPLACE);
    await aplicarMigracion(base);
    return base;
  } catch (error) {
    await base.close();
    throw error;
  }
}

before(async () => {
  migracion = await readFile(resolve(process.cwd(), MIGRACION), "utf8");
  db = await nuevaBase();
});
after(async () => {
  await db?.close();
});

// --- Ayudantes ----------------------------------------------------------------

function sola<T>(rows: T[]): T {
  assert.equal(rows.length, 1, "se esperaba exactamente una fila");
  return rows[0] as T;
}

const como = <T>(
  u: string | null,
  sql: string,
  params: unknown[] = [],
  rol?: Parameters<typeof comoUsuario>[3],
  base: PGlite = db,
) => comoUsuario(base, u, () => base.query<T>(sql, params), rol);

/** Cuenta con modo vendedor y nombre de negocio. */
async function nuevoComercio(nombre?: string, base: PGlite = db): Promise<string> {
  const id = await nuevoPerfil(base);
  await base.query(
    `update public.profiles
        set es_vendedor = true, seller_type = 'business', nombre_negocio = $2, categoria_negocio = 'comida',
            foto = 'https://ejemplo.invalid/' || $1 || '.webp'
      where id = $1`,
    [id, nombre ?? `Tienda ${id.slice(0, 8)}`],
  );
  return id;
}

const aparecer = (u: string | null, comunidad: string | null, si: boolean | null, rol?: "anon") =>
  como<{ r: { aparezco: boolean } }>(u, "select public.aparecer_en_directorio_comunidad($1, $2) as r",
    [comunidad, si], rol);
const encender = async (u: string, comunidad: string, si = true): Promise<boolean> =>
  sola((await aparecer(u, comunidad, si)).rows).r.aparezco;

const pedirPagina = (u: string | null, comunidad: string | null, despues?: [string | null, string | null] | null,
  limite?: number | null, rol?: "anon") =>
  como<Comercio>(u, "select * from public.comercios_de_comunidad($1, $2, $3, $4)",
    [comunidad, despues?.[0] ?? null, despues?.[1] ?? null, limite === undefined ? 30 : limite], rol);
const pagina = async (u: string, comunidad: string, despues?: [string, string] | null, limite?: number) =>
  (await pedirPagina(u, comunidad, despues, limite)).rows;
const ids = async (u: string, comunidad: string) => (await pagina(u, comunidad, null, 50)).map((c) => c.user_id);

const pedirEstado = (u: string | null, comunidad: string | null, rol?: "anon") =>
  como<Estado>(u, "select * from public.estado_directorio_comunidad($1)", [comunidad], rol);
const estado = async (u: string, comunidad: string) => sola((await pedirEstado(u, comunidad)).rows);

const pedirProductos = (u: string | null, creadores: string[], por?: number | null, rol?: "anon") =>
  como<Producto>(u, "select * from public.productos_de_comercios($1::uuid[], $2)",
    [creadores, por === undefined ? 3 : por], rol);

/** Una comunidad con dueno y n comercios miembros (sin aceptar el directorio). */
async function comunidadConComercios(n: number, o: { privada?: boolean } = {}) {
  const owner = await nuevoPerfil(db);
  const comunidad = await nuevaComunidad(db, owner, o);
  const comercios: string[] = [];
  for (let i = 0; i < n; i++) {
    const c = await nuevoComercio();
    await nuevoMiembro(db, comunidad, c);
    comercios.push(c);
  }
  return { owner, comunidad, comercios };
}

async function producto(
  creador: string,
  o: { titulo?: string; estatus?: string; oculto?: boolean; edad?: string; slug?: string } = {},
): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.products_services (creador_id, titulo, estatus, is_hidden, created_at, slug)
     values ($1, $2, $3::public.listing_status, $4, now() - $5::interval, $6) returning id`,
    [creador, o.titulo ?? "Producto", o.estatus ?? "disponible", o.oculto ?? false, o.edad ?? "0 seconds",
      o.slug ?? `p-${randomUUID().slice(0, 8)}`],
  );
  return sola(rows).id;
}

// --- Consentimiento -------------------------------------------------------------

test("nadie aparece sin aceptar, y la columna nace apagada", async () => {
  const { owner, comunidad, comercios } = await comunidadConComercios(3);
  const [a] = comercios as [string];
  assert.deepEqual(await pagina(a, comunidad), []);
  assert.deepEqual(await estado(owner, comunidad), { total: 0, aparezco: false, puedo_aparecer: false });
  assert.deepEqual(await estado(a, comunidad), { total: 0, aparezco: false, puedo_aparecer: true });
  const { rows } = await db.query<{ n: number }>(
    "select count(*)::int as n from public.community_members where community_id = $1 and en_directorio", [comunidad]);
  assert.equal(sola(rows).n, 0);
});

test("aceptar, repetir y retirar el consentimiento", async () => {
  const { owner, comunidad, comercios } = await comunidadConComercios(2);
  const [a, b] = comercios as [string, string];

  assert.equal(await encender(a, comunidad), true);
  assert.equal(await encender(a, comunidad), true); // repetir no falla ni duplica
  assert.deepEqual(await ids(owner, comunidad), [a]);
  assert.deepEqual(await estado(a, comunidad), { total: 1, aparezco: true, puedo_aparecer: true });
  assert.deepEqual(await estado(b, comunidad), { total: 1, aparezco: false, puedo_aparecer: true });

  // Solo la fila propia: b no tiene forma de encender a a, y apagar lo suyo no toca a nadie mas.
  assert.equal(await encender(b, comunidad, false), false);
  assert.deepEqual(await ids(owner, comunidad), [a]);

  assert.equal(await encender(a, comunidad, false), false);
  assert.equal(await encender(a, comunidad, false), false);
  assert.deepEqual(await ids(owner, comunidad), []);
});

test("solo datos publicos de la tienda", async () => {
  const { owner, comunidad, comercios } = await comunidadConComercios(1);
  const [a] = comercios as [string];
  await db.query("update public.profiles set nombre_negocio = 'Panaderia La Espiga' where id = $1", [a]);
  await encender(a, comunidad);
  const fila = sola(await pagina(owner, comunidad));
  assert.deepEqual(Object.keys(fila).sort(),
    ["categoria_negocio", "foto", "nombre", "nombre_orden", "trust_level", "user_id"]);
  assert.equal(fila.nombre, "Panaderia La Espiga");
  assert.equal(fila.nombre_orden, "panaderia la espiga");
  assert.equal(fila.categoria_negocio, "comida");
  assert.equal(fila.trust_level, "nuevo");
});

test("sin modo vendedor no se enciende; perderlo saca del directorio", async () => {
  const owner = await nuevoPerfil(db);
  const comunidad = await nuevaComunidad(db, owner);
  const vecino = await nuevoPerfil(db);
  await nuevoMiembro(db, comunidad, vecino);
  await esperaError(aparecer(vecino, comunidad, true), SIN_MODO_VENDEDOR, "22023");
  assert.equal(await encender(vecino, comunidad, false), false); // apagar siempre se puede
  assert.equal((await estado(vecino, comunidad)).puedo_aparecer, false);

  const tienda = await nuevoComercio();
  await nuevoMiembro(db, comunidad, tienda);
  await encender(tienda, comunidad);
  assert.deepEqual(await ids(owner, comunidad), [tienda]);
  await db.query("update public.profiles set es_vendedor = false where id = $1", [tienda]);
  assert.deepEqual(await ids(owner, comunidad), []);
  assert.equal((await estado(owner, comunidad)).total, 0);
});

test("cuenta suspendida: no enciende, pero si apaga", async () => {
  const { owner, comunidad, comercios } = await comunidadConComercios(1);
  const [a] = comercios as [string];
  await encender(a, comunidad);
  await db.query("update public.profiles set is_hidden = true where id = $1", [a]);
  await esperaError(aparecer(a, comunidad, true), SUSPENDIDA, "42501");
  // Oculta: ya no sale, aunque su fila diga que acepto.
  assert.deepEqual(await ids(owner, comunidad), []);
  assert.equal(await encender(a, comunidad, false), false);
  await db.query("update public.profiles set is_hidden = false where id = $1", [a]);
  assert.deepEqual(await ids(owner, comunidad), []);
});

test("datos que faltan y comunidades que no estan", async () => {
  const { comunidad, comercios } = await comunidadConComercios(1);
  const [a] = comercios as [string];
  await esperaError(aparecer(a, null, true), FALTAN_DATOS, "22023");
  await esperaError(aparecer(a, comunidad, null), FALTAN_DATOS, "22023");
  await esperaError(aparecer(a, randomUUID(), true), NO_DISPONIBLE, "P0002");
  await esperaError(aparecer(a, randomUUID(), false), NO_DISPONIBLE, "P0002");
  await esperaError(pedirPagina(a, null), FALTAN_DATOS, "22023");
  await esperaError(pedirPagina(a, randomUUID()), NO_DISPONIBLE, "P0002");
  await esperaError(pedirEstado(a, randomUUID()), NO_DISPONIBLE, "P0002");
  await esperaError(pedirPagina(a, comunidad, ["x", null]), FALTAN_DATOS, "22023");
  await esperaError(pedirPagina(a, comunidad, [null, randomUUID()]), FALTAN_DATOS, "22023");
});

test("salir, ser expulsado o vetado apaga el consentimiento; volver no lo enciende", async () => {
  const { owner, comunidad, comercios } = await comunidadConComercios(3);
  const [a, b, c] = comercios as [string, string, string];
  for (const x of comercios) await encender(x, comunidad);
  assert.equal((await ids(owner, comunidad)).length, 3);

  // a sale por su cuenta y vuelve.
  await como(a, "select public.alternar_membresia_comunidad($1)", [comunidad]);
  assert.deepEqual((await ids(owner, comunidad)).sort(), [b, c].sort());
  await como(a, "select public.alternar_membresia_comunidad($1)", [comunidad]);
  assert.equal((await estado(a, comunidad)).aparezco, false);
  assert.deepEqual((await ids(owner, comunidad)).sort(), [b, c].sort());

  // b es expulsado sin veto, c con veto.
  await como(owner, "select public.expulsar_miembro_comunidad($1, $2, false)", [comunidad, b]);
  await como(owner, "select public.expulsar_miembro_comunidad($1, $2, true)", [comunidad, c]);
  assert.deepEqual(await ids(owner, comunidad), []);
  const { rows } = await db.query<{ user_id: string; en_directorio: boolean }>(
    "select user_id, en_directorio from public.community_members where community_id = $1 and user_id = any($2)",
    [comunidad, [b, c]]);
  assert.ok(rows.every((r) => r.en_directorio === false));

  // El ex miembro ya no lee ni aparece.
  await esperaError(pedirPagina(b, comunidad), SOLO_MIEMBROS_LEEN, "42501");
  await esperaError(aparecer(b, comunidad, true), SOLO_MIEMBROS_APARECEN, "42501");
  await esperaError(aparecer(c, comunidad, false), SOLO_MIEMBROS_APARECEN, "42501");

  // Quitar el veto y volver: entra apagado.
  await como(owner, "select public.quitar_veto_comunidad($1, $2)", [comunidad, c]);
  await como(c, "select public.alternar_membresia_comunidad($1)", [comunidad]);
  assert.equal((await estado(c, comunidad)).aparezco, false);
  assert.deepEqual(await ids(owner, comunidad), []);
});

test("un vetado con la fila activa por otra via no sale (defensa extra)", async () => {
  const { owner, comunidad, comercios } = await comunidadConComercios(1);
  const [a] = comercios as [string];
  await encender(a, comunidad);
  // El trigger de veto impide dejar activa la fila de un vetado; se salta aqui como postgres para probar la
  // segunda mirada de la lectura.
  await db.exec("alter table public.community_members disable trigger user");
  try {
    await db.query("insert into public.community_bans (community_id, user_id) values ($1, $2)", [comunidad, a]);
  } finally {
    await db.exec("alter table public.community_members enable trigger user");
  }
  assert.deepEqual(await ids(owner, comunidad), []);
  assert.equal((await estado(owner, comunidad)).total, 0);
});

// --- Quien lee ------------------------------------------------------------------

test("un no miembro no lee el directorio, ni de una comunidad publica", async () => {
  const { comunidad, comercios } = await comunidadConComercios(1);
  await encender(comercios[0] as string, comunidad);
  const extrano = await nuevoPerfil(db);
  await esperaError(pedirPagina(extrano, comunidad), SOLO_MIEMBROS_LEEN, "42501");
  await esperaError(pedirEstado(extrano, comunidad), SOLO_MIEMBROS_LEEN, "42501");
  await esperaError(aparecer(extrano, comunidad, true), SIN_MODO_VENDEDOR, "22023");
  const tienda = await nuevoComercio();
  await esperaError(aparecer(tienda, comunidad, true), SOLO_MIEMBROS_APARECEN, "42501");
  // Un moderador global de VICINO tampoco: solo los admins.
  const moderador = await nuevoPerfil(db);
  await darRol(db, moderador, "moderator");
  await esperaError(pedirPagina(moderador, comunidad), SOLO_MIEMBROS_LEEN, "42501");

  const privada = await comunidadConComercios(1, { privada: true });
  await encender(privada.comercios[0] as string, privada.comunidad);
  await esperaError(pedirPagina(extrano, privada.comunidad), SOLO_MIEMBROS_LEEN, "42501");
  assert.equal((await ids(privada.owner, privada.comunidad)).length, 1);
});

test("sin sesion no lee ni escribe", async () => {
  const { comunidad } = await comunidadConComercios(0);
  await esperaError(pedirPagina(null, comunidad), SIN_SESION, "42501");
  await esperaError(pedirEstado(null, comunidad), SIN_SESION, "42501");
  await esperaError(aparecer(null, comunidad, true), SIN_SESION, "42501");
  assert.deepEqual((await pedirProductos(null, [randomUUID()])).rows, []);
});

test("anon no ejecuta ninguna funcion nueva ni lee el padron", async () => {
  const { comunidad, comercios } = await comunidadConComercios(1);
  await encender(comercios[0] as string, comunidad);
  await esperaError(pedirPagina(null, comunidad, null, 30, "anon"), SIN_PERMISO, "42501");
  await esperaError(pedirEstado(null, comunidad, "anon"), SIN_PERMISO, "42501");
  await esperaError(aparecer(null, comunidad, true, "anon"), SIN_PERMISO, "42501");
  await esperaError(pedirProductos(null, comercios, 3, "anon"), SIN_PERMISO, "42501");
  await esperaError(como(null, "select public.comunidad_exige_directorio($1)", [comunidad], "anon"), SIN_PERMISO,
    "42501");
  await esperaError(como(null, "select en_directorio from public.community_members", [], "anon"), SIN_PERMISO,
    "42501");
});

test("la puerta y el trigger no se ejecutan desde el cliente", async () => {
  const { owner, comunidad } = await comunidadConComercios(0);
  await esperaError(como(owner, "select public.comunidad_exige_directorio($1)", [comunidad]), SIN_PERMISO, "42501");
  await esperaError(como(owner, "select public.comunidad_salida_apaga_directorio()"), SIN_PERMISO, "42501");
});

test("la columna no se escribe directo, y el padron sigue siendo del mando", async () => {
  const { owner, comunidad, comercios } = await comunidadConComercios(2);
  const [a, b] = comercios as [string, string];
  await esperaError(
    como(a, "update public.community_members set en_directorio = true where user_id = $1", [a]),
    SIN_PERMISO, "42501");
  await esperaError(
    como(a, "insert into public.community_members (community_id, user_id, en_directorio) values ($1, $2, true)",
      [comunidad, randomUUID()]),
    SIN_PERMISO, "42501");
  // Un miembro raso solo ve su fila; el dueno, el padron entero (como en la fase 1).
  const propias = await como<{ user_id: string }>(a,
    "select user_id, en_directorio from public.community_members where community_id = $1", [comunidad]);
  assert.deepEqual(propias.rows.map((r) => r.user_id), [a]);
  const padron = await como<{ user_id: string }>(owner,
    "select user_id from public.community_members where community_id = $1", [comunidad]);
  assert.deepEqual(padron.rows.map((r) => r.user_id).sort(), [owner, a, b].sort());
});

test("un admin de VICINO lee sin ser miembro y con la comunidad caida; un miembro no", async () => {
  const { comunidad, comercios } = await comunidadConComercios(1);
  const [a] = comercios as [string];
  await encender(a, comunidad);
  const admin = await nuevoPerfil(db);
  await darRol(db, admin, "admin");
  assert.deepEqual(await ids(admin, comunidad), [a]);
  assert.deepEqual(await estado(admin, comunidad), { total: 1, aparezco: false, puedo_aparecer: false });

  await db.query("update public.communities set archived_at = now() where id = $1", [comunidad]);
  await esperaError(pedirPagina(a, comunidad), NO_DISPONIBLE, "P0002");
  await esperaError(pedirEstado(a, comunidad), NO_DISPONIBLE, "P0002");
  await esperaError(aparecer(a, comunidad, true), NO_DISPONIBLE, "P0002");
  assert.equal(await encender(a, comunidad, false), false); // retirarse con la comunidad archivada si
  assert.deepEqual(await ids(admin, comunidad), []);

  const oculta = await comunidadConComercios(1);
  await encender(oculta.comercios[0] as string, oculta.comunidad);
  await db.query("update public.communities set is_hidden = true where id = $1", [oculta.comunidad]);
  await esperaError(pedirPagina(oculta.owner, oculta.comunidad), NO_DISPONIBLE, "P0002");
  assert.equal((await ids(admin, oculta.comunidad)).length, 1);
});

test("bloqueos en cualquier sentido: no se ven entre ellos, los demas si", async () => {
  const { owner, comunidad, comercios } = await comunidadConComercios(3);
  const [a, b, c] = comercios as [string, string, string];
  for (const x of comercios) await encender(x, comunidad);
  await bloquear(db, a, b); // a bloquea a b
  assert.deepEqual((await ids(a, comunidad)).sort(), [a, c].sort());
  assert.deepEqual((await ids(b, comunidad)).sort(), [b, c].sort());
  assert.equal((await estado(a, comunidad)).total, 2);
  assert.equal((await ids(owner, comunidad)).length, 3);
  // El dueno bloquea a c: c no sale para el dueno, y el dueno no aparece (no es comercio) de todos modos.
  await bloquear(db, c, owner);
  assert.deepEqual((await ids(owner, comunidad)).sort(), [a, b].sort());
});

// --- Paginas --------------------------------------------------------------------

test("420 comercios: paginas de 30 sin repetir ni saltar, por nombre", async () => {
  const owner = await nuevoPerfil(db);
  const comunidad = await nuevaComunidad(db, owner);
  const N = 420;
  // Altas en bloque (como postgres): nombres con repetidos para probar el desempate por user_id.
  await db.query(
    `with nuevos as (
       select gen_random_uuid() as id, g from generate_series(1, $2::int) g
     ), u as (
       insert into auth.users (id) select id from nuevos returning id
     ), p as (
       insert into public.profiles (id, nombre, username, es_vendedor, seller_type, nombre_negocio)
       select n.id, 'Persona', 'd_' || left(replace(n.id::text, '-', ''), 24), true, 'business',
              'Tienda ' || lpad(((n.g * 7) % 140)::text, 3, '0')
         from nuevos n
       returning id
     )
     insert into public.community_members (community_id, user_id, en_directorio)
     select $1, p.id, true from p`,
    [comunidad, N],
  );
  // Cinco que no aceptaron.
  for (let i = 0; i < 5; i++) {
    const x = await nuevoComercio("Tienda 000");
    await nuevoMiembro(db, comunidad, x);
  }
  assert.equal((await estado(owner, comunidad)).total, N);

  const vistos: Comercio[] = [];
  let cursor: [string, string] | null = null;
  let paginas = 0;
  for (;;) {
    const filas: Comercio[] = await pagina(owner, comunidad, cursor);
    paginas++;
    assert.ok(filas.length <= 30);
    vistos.push(...filas);
    if (filas.length < 30) break;
    const ultima = filas[filas.length - 1] as Comercio;
    cursor = [ultima.nombre_orden, ultima.user_id];
    assert.ok(paginas < 30, "demasiadas paginas");
  }
  assert.equal(vistos.length, N);
  assert.equal(new Set(vistos.map((v) => v.user_id)).size, N);
  assert.equal(paginas, 15); // 14 llenas y una vacia
  for (let i = 1; i < vistos.length; i++) {
    const p = vistos[i - 1] as Comercio;
    const q = vistos[i] as Comercio;
    const { rows } = await db.query<{ ok: boolean }>("select ($1::text, $2::uuid) < ($3::text, $4::uuid) as ok",
      [p.nombre_orden, p.user_id, q.nombre_orden, q.user_id]);
    assert.ok(sola(rows).ok, `orden roto entre ${i - 1} y ${i}`);
  }

  // El tope de pagina se acota a 1..50.
  assert.equal((await pagina(owner, comunidad, null, 500)).length, 50);
  assert.equal((await pagina(owner, comunidad, null, 0)).length, 1);
  assert.equal((await pedirPagina(owner, comunidad, null, null)).rows.length, 30);
});

// --- Productos ------------------------------------------------------------------

test("productos: solo disponibles y no ocultas, las mas nuevas, por comercio", async () => {
  const { owner, comercios } = await comunidadConComercios(2);
  const [a, b] = comercios as [string, string];
  const viejo = await producto(a, { titulo: "Viejo", edad: "5 days" });
  const medio = await producto(a, { titulo: "Medio", edad: "3 days" });
  const nuevo = await producto(a, { titulo: "Nuevo", edad: "1 day" });
  const nuevisimo = await producto(a, { titulo: "Nuevisimo", edad: "1 hour" });
  await producto(a, { titulo: "Pausado", estatus: "pausado" });
  await producto(a, { titulo: "Oculto", oculto: true });
  const deB = await producto(b, { titulo: "De B" });

  const filas = (await pedirProductos(owner, [a, b, a])).rows;
  assert.deepEqual(filas.filter((f) => f.creador_id === a).map((f) => f.id), [nuevisimo, nuevo, medio]);
  assert.deepEqual(filas.filter((f) => f.creador_id === b).map((f) => f.id), [deB]);

  assert.equal((await pedirProductos(owner, [a], 10)).rows.length, 4); // tope 6, solo hay 4 visibles
  assert.equal((await pedirProductos(owner, [a], 0)).rows.length, 1);
  assert.equal((await pedirProductos(owner, [a], null)).rows.length, 3);
  assert.ok((await pedirProductos(owner, [a], 6)).rows.some((f) => f.id === viejo));

  // El dueno de la tienda y un admin tampoco ven lo pausado ni lo oculto aqui (la policy si los dejaria).
  const admin = await nuevoPerfil(db);
  await darRol(db, admin, "admin");
  for (const quien of [a, admin]) {
    const titulos = (await pedirProductos(quien, [a], 6)).rows.map((f) => f.titulo);
    assert.ok(!titulos.includes("Pausado") && !titulos.includes("Oculto"), `${quien} ve lo que no debe`);
  }
});

test("productos: la RLS de products_services manda (bloqueo y perfil oculto)", async () => {
  const { owner, comercios } = await comunidadConComercios(2);
  const [a, b] = comercios as [string, string];
  await producto(a);
  await producto(b);
  await bloquear(db, owner, a);
  assert.deepEqual((await pedirProductos(owner, [a, b])).rows.map((f) => f.creador_id), [b]);
  await db.query("update public.profiles set is_hidden = true where id = $1", [b]);
  assert.deepEqual((await pedirProductos(owner, [a, b])).rows, []);
});

test("productos: categoria principal y a lo mas 50 comercios", async () => {
  const { owner, comercios } = await comunidadConComercios(1);
  const [a] = comercios as [string];
  const p = await producto(a, { slug: "pan-de-muerto" });
  const { rows: cats } = await db.query<{ id: string; slug: string }>(
    "insert into public.categories (nombre, slug) values ('Comida', 'comida'), ('Postres', 'postres') returning id, slug");
  const comida = cats.find((c) => c.slug === "comida")!.id;
  const postres = cats.find((c) => c.slug === "postres")!.id;
  await db.query(
    "insert into public.product_categories (product_id, categoria_id, is_primary) values ($1, $2, false), ($1, $3, true)",
    [p, comida, postres]);
  const fila = sola((await pedirProductos(owner, [a])).rows);
  assert.equal(fila.categoria_slug, "postres");
  assert.equal(fila.slug, "pan-de-muerto");

  // 60 ids: solo se miran 50 (no truena ni se pasa).
  const muchos = Array.from({ length: 60 }, () => randomUUID());
  assert.deepEqual((await pedirProductos(owner, muchos)).rows, []);
});

// --- La migracion ---------------------------------------------------------------

test("las funciones: definer, invoker, search_path y quien ejecuta", async () => {
  const { rows } = await db.query<{ f: string; definer: boolean; auth: boolean; anon: boolean }>(
    `select p.oid::regprocedure::text as f, p.prosecdef as definer,
            has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth,
            has_function_privilege('anon', p.oid, 'EXECUTE') as anon
       from pg_proc p
      where p.pronamespace = 'public'::regnamespace
        and p.proname in ('aparecer_en_directorio_comunidad', 'estado_directorio_comunidad', 'comercios_de_comunidad',
                          'productos_de_comercios', 'comunidad_exige_directorio', 'comunidad_salida_apaga_directorio')
      order by 1`);
  const por = Object.fromEntries(rows.map((r) => [r.f.replace(/\(.*$/, ""), r]));
  assert.equal(rows.length, 6);
  assert.equal(por.productos_de_comercios?.definer, false, "productos_de_comercios tiene que ser INVOKER");
  for (const r of rows) assert.equal(r.anon, false, `anon ejecuta ${r.f}`);
  for (const n of ["comunidad_exige_directorio", "comunidad_salida_apaga_directorio"]) {
    assert.equal(por[n]?.auth, false, `authenticated ejecuta ${n}`);
  }
});

test("aplicarla dos veces no falla y no cambia el consentimiento", async () => {
  const { owner, comunidad, comercios } = await comunidadConComercios(1);
  await encender(comercios[0] as string, comunidad);
  await aplicarMigracion(db);
  assert.equal((await ids(owner, comunidad)).length, 1);
});

test("la reversion deja la base sin el directorio y se puede volver a aplicar", async () => {
  const base = await nuevaBase();
  try {
    const rollback = await readFile(resolve(process.cwd(), ROLLBACK), "utf8");
    await base.exec(rollback);
    const { rows } = await base.query<{ n: number }>(
      `select count(*)::int as n from pg_attribute
        where attrelid = 'public.community_members'::regclass and attname = 'en_directorio' and not attisdropped`);
    assert.equal(sola(rows).n, 0);
    await base.exec(rollback); // dos veces
    await aplicarMigracion(base);
    const owner = await nuevoPerfil(base);
    const comunidad = await nuevaComunidad(base, owner);
    const tienda = await nuevoComercio(undefined, base);
    await nuevoMiembro(base, comunidad, tienda);
    await como(tienda, "select public.aparecer_en_directorio_comunidad($1, true)", [comunidad], undefined, base);
    const { rows: filas } = await como<Comercio>(owner, "select * from public.comercios_de_comunidad($1)",
      [comunidad], undefined, base);
    assert.deepEqual(filas.map((f) => f.user_id), [tienda]);
  } finally {
    await base.close();
  }
});

// --- Contratos con la app -------------------------------------------------------

const TIPO_TS: Record<string, string> = {
  uuid: "string",
  text: "string",
  integer: "number",
  boolean: "boolean",
  "uuid[]": "string[]",
};

function argumentosSql(sql: string, nombre: string) {
  const m = sql.match(new RegExp(`create or replace function public\\.${nombre}\\s*\\(([^)]*)\\)\\s*returns`, "i"));
  assert.ok(m, `no se encontro la firma de ${nombre} en la migracion`);
  return m[1]!
    .split(",")
    .map((p) => p.trim().replace(/\s+/g, " "))
    .filter((p) => p !== "")
    .map((p) => {
      const partes = p.match(/^(p_[a-z_0-9]+) (.+?)(?: default .+)?$/i);
      assert.ok(partes, `parametro ilegible en ${nombre}: ${p}`);
      return { nombre: partes[1]!, opcional: / default /i.test(p), tipo: TIPO_TS[partes[2]!.toLowerCase()] ?? "?" };
    })
    .sort((a, b) => a.nombre.localeCompare(b.nombre));
}

function argsDeTipos(tipos: string, nombre: string) {
  // El generador escribe Args en varias lineas o, cuando cabe, en una sola
  // (`Args: { p_a: string; p_b?: number }`), a veces con toda la entrada en
  // una linea (`nombre: { Args: { ... }; Returns: Json }`). Las tres valen.
  const multi = tipos.match(new RegExp(`\\n      ${nombre}: \\{\\n        Args: \\{\\n([^}]*?) {8}\\}\\n`));
  const una = multi
    ? null
    : (tipos.match(new RegExp(`\\n      ${nombre}: \\{\\n        Args: \\{ ([^}\\n]*?) \\}\\n`)) ??
      tipos.match(new RegExp(`\\n      ${nombre}: \\{ Args: \\{ ([^}\\n]*?) \\}; Returns: `)));
  assert.ok(multi || una, `no hay entrada con Args para ${nombre} en database.types.ts`);
  const lineas = multi ? multi[1]!.split("\n") : una![1]!.split("; ").map((l) => `          ${l}`);
  return lineas
    .filter((l) => l.trim() !== "")
    .map((l) => {
      const k = l.match(/^ {10}([a-z_0-9]+)(\?)?: (.+)$/);
      assert.ok(k, `linea de Args ilegible en ${nombre}: ${l}`);
      return { nombre: k[1]!, opcional: k[2] === "?", tipo: k[3]! };
    })
    .sort((a, b) => a.nombre.localeCompare(b.nombre));
}

test("database.types.ts lleva las cuatro RPC con los argumentos de la migracion", () => {
  const tipos = readFileSync(resolve(process.cwd(), "apps/web/types/database.types.ts"), "utf8");
  const rpc = [...migracion.matchAll(/grant execute on function public\.([a-z_]+)\(/gi)].map((m) => m[1]!);
  assert.deepEqual(rpc.sort(), ["aparecer_en_directorio_comunidad", "comercios_de_comunidad",
    "estado_directorio_comunidad", "productos_de_comercios"]);
  for (const nombre of rpc) assert.deepEqual(argsDeTipos(tipos, nombre), argumentosSql(migracion, nombre), nombre);
  assert.match(tipos, /\n {10}en_directorio: boolean\n/, "Row de community_members sin en_directorio");
});

test("cada mensaje nuevo tiene su version acentuada (o no la necesita)", () => {
  const literales = [...migracion.matchAll(/raise\s+exception\s+'((?:[^']|'')*)'/gi)]
    .map((m) => m[1]!.replace(/''/g, "'"))
    .filter((l) => !l.startsWith("PREFLIGHT") && !l.startsWith("SOBRECARGAS") && !l.startsWith("VERIFY"));
  const sinTilde = new Set(["Faltan datos.", "Activa tu modo vendedor para aparecer en el directorio."]);
  const faltan = [...new Set(literales)].filter((l) => !sinTilde.has(l) && acentuar(l) === l);
  assert.deepEqual(faltan, []);
  assert.equal(acentuar("Unete a la comunidad para ver sus comercios."), "Únete a la comunidad para ver sus comercios.");
});
