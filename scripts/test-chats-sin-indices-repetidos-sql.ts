/**
 * 20261231005500: los dos índices de chats de una sola columna se van, y lo que contestaban lo contestan los de 20261227000600.
 *
 * En PGlite, con los índices tal como los crean sus migraciones.
 *
 *   pnpm exec tsx scripts/test-chats-sin-indices-repetidos-sql.ts
 */
import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { leerDelRepo } from "./lib/pglite-moderacion";
import { aplicar, revertir } from "./lib/probar-migracion";

const NOMBRE = "20261231005500_chats_sin_indices_repetidos";
const MIGRACION = `supabase/migrations/${NOMBRE}.sql`;
const REGRESO = `docs/rollback/${NOMBRE}_rollback.sql`;
const VIEJOS = ["idx_chats_comprador", "idx_chats_vendedor"];

/** Los índices de chats que crea una migración. */
async function indicesDe(migracion: string, cuantos: number): Promise<string> {
  const hallados = (await leerDelRepo(`supabase/migrations/${migracion}.sql`))
    .match(/^CREATE (?:UNIQUE )?INDEX (?:IF NOT EXISTS )?idx_chats_[^;]+;/gm) ?? [];
  assert.equal(hallados.length, cuantos, migracion);
  return hallados.join("\n");
}

let db: PGlite;
before(async () => {
  db = new PGlite();
  await db.exec(`
    create schema supabase_migrations;
    create table supabase_migrations.schema_migrations (version text primary key, name text);
    create table public.profiles (id int primary key);
    create table public.chats (
      id int primary key, comprador_id int not null references public.profiles(id) on delete cascade,
      vendedor_id int not null references public.profiles(id) on delete cascade, updated_at timestamptz default now(),
      no_leidos_comprador int default 0, no_leidos_vendedor int default 0);
    insert into public.profiles select generate_series(1, 400);
    insert into public.chats (id, comprador_id, vendedor_id, updated_at)
      select g, 1 + g % 200, 201 + (g / 200) % 200, now() - g * interval '1 minute' from generate_series(1, 20000) g;`);
  await db.exec(await indicesDe("20260320000009_chats_messages", 4));
  await db.exec(await indicesDe("20261227000600_chats_por_paginas", 4));
});
after(() => db.close());

const indices = async () => (await db.query<{ d: string }>("select indexdef as d from pg_indexes where tablename = 'chats' order by 1")).rows.map(({ d }) => d);
const nombres = async () => (await db.query<{ n: string }>("select indexname as n from pg_indexes where tablename = 'chats' order by 1")).rows.map(({ n }) => n);

/** Lo que se busca por cada lado: al irse una cuenta, al leer sus chats y al pedir los más nuevos. */
const BUSQUEDAS = ["comprador_id", "vendedor_id"].flatMap((columna) => {
  const quien = columna === "comprador_id" ? 7 : 207;
  return [
    `select 1 from only public.chats x where ${columna} operator(pg_catalog.=) ${quien} for key share of x`,
    `select id from public.chats where ${columna} = ${quien}`,
    `select id from public.chats where ${columna} = ${quien} order by updated_at desc, id desc limit 30`,
  ];
});
async function leenTodo(): Promise<string[]> {
  await db.exec("analyze");
  const todas: string[] = [];
  for (const busqueda of BUSQUEDAS) {
    const { rows } = await db.query<Record<string, string>>(`explain ${busqueda}`);
    if (rows.some((r) => /Seq Scan/.test(r["QUERY PLAN"] ?? ""))) todas.push(busqueda);
  }
  return todas;
}

test("se van los dos, los demás siguen y ninguna búsqueda lee la tabla entera; otra vez, igual", async () => {
  const antes = await nombres();
  for (const viejo of VIEJOS) assert.ok(antes.includes(viejo), viejo);
  assert.deepEqual(await leenTodo(), []);
  for (let i = 0; i < 2; i++) {
    await aplicar(db, MIGRACION);
    assert.deepEqual(await nombres(), antes.filter((nombre) => !VIEJOS.includes(nombre)));
    assert.deepEqual(await leenTodo(), []);
  }
  await db.exec("begin; delete from public.profiles where id = 7;");
  assert.deepEqual((await db.query("select 1 from public.chats where comprador_id = 7")).rows, [], "al irse una cuenta se van sus chats");
  await db.exec("rollback");
});

test("el regreso los pone como estaban, y se puede correr dos veces", async () => {
  await db.query("insert into supabase_migrations.schema_migrations (version) values ($1)", [NOMBRE.slice(0, 14)]);
  for (let i = 0; i < 2; i++) await revertir(db, REGRESO);
  const puestos = await indices();
  assert.deepEqual(puestos.filter((d) => /INDEX idx_chats_(comprador|vendedor) /.test(d)), [
    "CREATE INDEX idx_chats_comprador ON public.chats USING btree (comprador_id)",
    "CREATE INDEX idx_chats_vendedor ON public.chats USING btree (vendedor_id)",
  ]);
  assert.deepEqual((await db.query("select version from supabase_migrations.schema_migrations")).rows, []);
});

for (const [que, cambio] of [
  ["falta uno de los que se quedan", "drop index public.idx_chats_vendedor_recientes"],
  ["el que se queda es parcial", "drop index public.idx_chats_vendedor_recientes; create index idx_chats_vendedor_recientes on public.chats (vendedor_id) where id > 5"],
  ["el que se queda empieza por otra columna", "drop index public.idx_chats_vendedor_recientes; create index idx_chats_vendedor_recientes on public.chats (updated_at, vendedor_id)"],
  ["el que se quita es otro", "drop index public.idx_chats_vendedor; create index idx_chats_vendedor on public.chats (vendedor_id, id)"],
] as const) {
  test(`si ${que}, no se quita ninguno`, async () => {
    const antes = await indices();
    await db.exec(`begin; ${cambio}; savepoint freno;`);
    const puestos = await indices();
    await assert.rejects(db.exec(await leerDelRepo(MIGRACION)), /No se quita nada/);
    await db.exec("rollback to savepoint freno");
    assert.deepEqual(await indices(), puestos);
    await db.exec("rollback");
    assert.deepEqual(await indices(), antes);
  });
}
