/**
 * 20261231005700: el ranking cuenta cada venta en la categoría principal que hoy tiene su publicación.
 *
 * En PGlite: sin red, cuentas ni llaves reales. Las funciones son las del repo; PostGIS es de mentira, con la distancia en línea recta.
 *
 *   pnpm exec tsx scripts/test-ranking-sigue-a-la-categoria-sql.ts
 */
import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { funcionDe } from "./lib/migraciones.mjs";
import { aplicar, conOtraLinea, definicion, foto, revertir } from "./lib/probar-migracion";

const NOMBRE = "20261231005700_el_ranking_sigue_a_la_categoria_principal";
const MIGRACION = `supabase/migrations/${NOMBRE}.sql`;
const REGRESO = `docs/rollback/${NOMBRE}_rollback.sql`;
const RECALCULA = "public.recompute_seller_rankings_for_category(uuid,text)";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [ANA, BETO, COMPRA] = [1, 2, 9].map(id) as [string, string, string];
const [COMIDA, LIBROS, ROPA] = [11, 12, 13].map(id) as [string, string, string];
const [MUDADA, FIJA, ANTIGUA] = [21, 22, 23].map(id) as [string, string, string];

let db: PGlite;
before(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema vicino_guard; create schema supabase_migrations;
    create table supabase_migrations.schema_migrations (version text primary key);
    create domain public.geography as point;
    create function public.st_makepoint(float8, float8) returns point immutable language sql as $$ select point($1, $2) $$;
    create function public.st_distance(public.geography, public.geography) returns float8 immutable language sql as
      $$ select ($1::point <-> $2::point) * 111000 $$;
    create function public.st_dwithin(public.geography, public.geography, float8) returns boolean immutable language sql as
      $$ select ($1::point <-> $2::point) * 111000 <= $3 $$;
    create function public.profile_public_name(text, boolean, text, text) returns text immutable language sql as $$ select $1 $$;
    create table public.profiles (id uuid primary key, nombre text, foto text, es_vendedor boolean, seller_type text, nombre_negocio text,
      trust_points int default 0, trust_level text default 'nuevo', is_hidden boolean default false);
    create table public.categories (id uuid primary key, activo boolean default true);
    create table public.products_services (id uuid primary key, creador_id uuid, categoria_id uuid, estatus text default 'disponible',
      is_hidden boolean default false, ubicacion_mapa point, created_at timestamptz default now());
    create table public.product_categories (product_id uuid, categoria_id uuid, is_primary boolean not null default false, primary key (product_id, categoria_id));
    create unique index product_categories_one_primary on public.product_categories (product_id) where is_primary;
    create table public.sale_confirmations (id uuid primary key default gen_random_uuid(), seller_id uuid, buyer_id uuid, product_id uuid,
      precio_acordado numeric, status text, completed_at timestamptz);
    create table public.reviews (id uuid, reviewed_id uuid, reviewer_id uuid, rating int, review_type text, is_hidden boolean, created_at timestamptz);
    create table public.chats (id uuid, vendedor_id uuid, comprador_id uuid, created_at timestamptz);
    create table public.messages (chat_id uuid, autor_id uuid, message_type text, is_hidden boolean, created_at timestamptz);
    create table public.cuentas_internas (user_id uuid);
    create table public.seller_rankings (id uuid primary key default gen_random_uuid(), seller_id uuid, category_id uuid, period text,
      composite_score numeric(7,2), ventas_count int, ingresos numeric(12,2), rating_avg numeric(3,2), response_avg_minutes int,
      trust_points_snapshot int, is_frozen boolean not null default false, computed_at timestamptz default now(), unique (seller_id, category_id, period));
    insert into public.profiles (id, nombre) values ('${ANA}', 'Ana'), ('${BETO}', 'Beto'), ('${COMPRA}', 'Compra');
    insert into public.categories (id) values ('${COMIDA}'), ('${LIBROS}'), ('${ROPA}');`);
  await db.exec(funcionDe("20261102120100_neutralizar_ventas_de_prueba", "public.recompute_seller_rankings_for_category"));
  await db.exec(funcionDe("20261206230000_cerca_de_ti_sobre_el_punto_publico", "public.get_ranking_hiperlocal"));
  await db.exec(`
    revoke all on function ${RECALCULA} from public; grant execute on function ${RECALCULA} to service_role;
    -- Las tres se publicaron en Comida. Una se cambió a Libros y tiene Comida de segunda; otra sigue igual; la antigua no tiene principal.
    insert into public.products_services (id, creador_id, categoria_id, ubicacion_mapa) values
      ('${MUDADA}', '${ANA}', '${COMIDA}', point(-98.2, 19.04)), ('${FIJA}', '${BETO}', '${COMIDA}', point(-98.2, 19.04)),
      ('${ANTIGUA}', '${BETO}', '${COMIDA}', point(-98.2, 19.04));
    insert into public.product_categories values ('${MUDADA}', '${LIBROS}', true), ('${MUDADA}', '${COMIDA}', false), ('${FIJA}', '${COMIDA}', true);
    insert into public.sale_confirmations (seller_id, buyer_id, product_id, precio_acordado, status, completed_at) values
      ('${ANA}', '${COMPRA}', '${MUDADA}', 100, 'completed', '2026-12-10T12:00Z'),
      ('${BETO}', '${COMPRA}', '${FIJA}', 50, 'completed', '2026-12-10T12:00Z'),
      ('${BETO}', '${COMPRA}', '${ANTIGUA}', 70, 'completed', '2026-12-11T12:00Z'),
      ('${ANA}', '${COMPRA}', '${MUDADA}', 100, 'completed', '2026-11-10T12:00Z');`);
});
after(() => db.close());

const recalcula = async (...periodos: string[]): Promise<void> => {
  for (const periodo of periodos) for (const c of [COMIDA, LIBROS, ROPA]) await db.query("select public.recompute_seller_rankings_for_category($1, $2)", [c, periodo]);
};
const NOMBRES: Record<string, string> = { [ANA]: "ana", [BETO]: "beto", [COMIDA]: "comida", [LIBROS]: "libros", [ROPA]: "ropa" };
const filas = async (): Promise<string[]> =>
  (await db.query<{ s: string; c: string; p: string; v: number }>("select seller_id as s, category_id as c, period as p, ventas_count as v from public.seller_rankings"))
    .rows.map(({ s, c, p, v }) => `${p} ${NOMBRES[c]}: ${NOMBRES[s]} ${v}`).sort();
const podio = async (categoria: string): Promise<string[]> =>
  (await db.query<{ n: string }>("select display_name as n from public.get_ranking_hiperlocal($1, '2026-12', 19.04, -98.2)", [categoria])).rows.map(({ n }) => n);

let deAntes: string[];
test("antes: la venta de la publicación que cambió sigue contando en la categoría de antes", async () => {
  deAntes = await foto(db);
  await recalcula("2026-11", "2026-12");
  assert.deepEqual(await filas(), ["2026-11 comida: ana 1", "2026-12 comida: ana 1", "2026-12 comida: beto 2"]);
  assert.deepEqual(await podio(LIBROS), []);
});

test("después: aplicarla no toca filas, y al recalcular el mes la venta pasa a la categoría nueva; los demás meses, igual", async () => {
  const antes = await filas();
  await aplicar(db, MIGRACION);
  assert.deepEqual(await filas(), antes);
  await recalcula("2026-12");
  assert.deepEqual(await filas(), ["2026-11 comida: ana 1", "2026-12 comida: beto 2", "2026-12 libros: ana 1"]);
  assert.deepEqual(await podio(LIBROS), ["Ana"]);
  assert.deepEqual(await podio(COMIDA), ["Beto"]);
  const puesta = await foto(db);
  await aplicar(db, MIGRACION);
  assert.deepEqual(await foto(db), puesta, "otra vez, nada");
});

test("una categoría secundaria no cuenta, y si vuelve a cambiar, el ranking la sigue", async () => {
  await db.exec(`update public.product_categories set is_primary = false where product_id = '${MUDADA}';
    insert into public.product_categories values ('${MUDADA}', '${ROPA}', true)`);
  await recalcula("2026-12");
  assert.deepEqual(await filas(), ["2026-11 comida: ana 1", "2026-12 comida: beto 2", "2026-12 ropa: ana 1"]);
});

test("una fila congelada no se quita", async () => {
  await db.exec(`insert into public.seller_rankings (seller_id, category_id, period, ventas_count, is_frozen) values ('${ANA}', '${COMIDA}', '2026-12', 1, true)`);
  await recalcula("2026-12");
  assert.ok((await filas()).includes("2026-12 comida: ana 1"));
  await db.exec("delete from public.seller_rankings where is_frozen");
});

test("el regreso deja las dos funciones como estaban, y se puede repetir", async () => {
  await db.query("insert into supabase_migrations.schema_migrations values ($1)", [NOMBRE.slice(0, 14)]);
  for (let i = 0; i < 2; i++) await revertir(db, REGRESO);
  assert.deepEqual(await foto(db), deAntes);
  assert.deepEqual((await db.query("select * from supabase_migrations.schema_migrations")).rows, []);
  await recalcula("2026-12");
  assert.deepEqual(await filas(), ["2026-11 comida: ana 1", "2026-12 comida: ana 1", "2026-12 comida: beto 2"]);
});

test("también va encima de la del desempate (20261231006300), y el regreso la devuelve", async () => {
  const firma = "public.get_ranking_hiperlocal(uuid,text,float8,float8,integer,integer)";
  const sinDesempate = await definicion(db, firma);
  const conDesempate = sinDesempate.replace(/( {17})f\.computed_at {12}ASC\r?\n/, (_, margen: string) => [
    "f.computed_at            ASC,", "-- Todas las filas de una corrida llevan la misma hora: sin esto, dos que",
    "-- empatan en todo cambian de lugar entre una visita y otra.", "f.seller_id              ASC", ""].map((linea) => linea && margen + linea).join("\n"));
  await db.exec(conDesempate);
  const puesta = await foto(db);
  await aplicar(db, MIGRACION);
  assert.match(await definicion(db, firma), /f\.seller_id +ASC/);
  await recalcula("2026-12");
  assert.deepEqual([await podio(ROPA), await podio(COMIDA)], [["Ana"], ["Beto"]]);
  const encima = await foto(db);
  await aplicar(db, MIGRACION);
  assert.deepEqual(await foto(db), encima, "otra vez, nada");
  await revertir(db, REGRESO);
  assert.deepEqual(await foto(db), puesta);
  await db.exec(sinDesempate);
});

test("con otra versión de una función no cambia ninguna de las dos", async () => {
  await db.exec(conOtraLinea(await definicion(db, "public.get_ranking_hiperlocal(uuid,text,float8,float8,integer,integer)")));
  const puestas = await foto(db);
  await assert.rejects(aplicar(db, MIGRACION), /FRENO: public\.get_ranking_hiperlocal.* no es la esperada/);
  assert.deepEqual(await foto(db), puestas);
});
