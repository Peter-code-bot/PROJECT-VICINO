/**
 * Una publicacion puede decir por que se cobra su precio, y la web lee las unidades de toda una
 * pagina de una sola vez (20261228000200).
 *
 * PostgreSQL en WASM (PGlite): sin red, cuentas ni claves reales. Las politicas de products_services
 * salen de las migraciones que las dejaron asi, y los permisos son por columna, como en produccion.
 * Cada llamada entra con el rol del cliente.
 *
 *   pnpm exec tsx scripts/test-unidad-del-precio-sql.ts
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import path from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { UNIDADES_PRECIO } from "../packages/shared/src/validators/product";
import { comoUsuario, darRol, esperaError, nuevoPerfil } from "./lib/pglite-comunidades";
import { aplicar, crearBaseModeracion, crearMarcador, estado, leerDelRepo, nuevoProducto, revertir } from "./lib/pglite-moderacion";

const MIGRACION = "supabase/migrations/20261228000200_unidad_del_precio.sql";
const REVERSION = "docs/rollback/20261228000200_unidad_del_precio_rollback.sql";
const FUNCION = "public.unidades_de_precio(uuid[])";

const migracion = (archivo: string) => leerDelRepo(`supabase/migrations/${archivo}`);

/** Lo que las migraciones de antes hicieron con las politicas de products_services, en orden. */
async function politicasDePublicaciones(): Promise<string[]> {
  const deAntes = (await readdir(new URL("../supabase/migrations/", import.meta.url)))
    .filter((archivo) => /^\d{14}_.+\.sql$/.test(archivo) && archivo < path.basename(MIGRACION)).sort();
  const suyas = /^(?:create|alter|drop) policy (?:if exists )?"[^"]+"\s+on (?:public\.)?products_services\b[^;]*;/gim;
  return (await Promise.all(deAntes.map(migracion))).flatMap((sql) => sql.match(suyas) ?? []);
}

async function base(): Promise<PGlite> {
  const db = await crearBaseModeracion();
  const tipo = /CREATE TYPE listing_status AS ENUM[^;]*;/.exec(await migracion("20260320000001_extensions_enums.sql"));
  assert.ok(tipo, "20260320000001 ya no crea listing_status");
  await db.exec(`${tipo[0]}
    alter table public.products_services
      add column titulo text, add column precio numeric(10,2) not null default 100,
      add column estatus public.listing_status default 'disponible';
    alter table public.products_services enable row level security;
    grant select (id, creador_id, titulo, precio, estatus, is_hidden) on public.products_services to anon, authenticated;
    grant insert on public.products_services to authenticated;
    grant update (titulo, precio, estatus) on public.products_services to authenticated;
    grant select (id, es_vendedor, is_hidden) on public.profiles to anon, authenticated;
    create policy "perfiles visibles" on public.profiles for select using (true);`);
  await db.exec(await migracion("20260819000000_products_services_modo_precio_column.sql"));
  for (const politica of await politicasDePublicaciones()) await db.exec(politica);
  return db;
}

async function nuevoVendedor(db: PGlite): Promise<string> {
  const id = await nuevoPerfil(db);
  await db.query("update public.profiles set es_vendedor = true where id = $1", [id]);
  return id;
}

/** Lo que manda vender/actions.ts al editar: solo toca las suyas. Devuelve cuantas cambio. */
const editar = (db: PGlite, quien: string | null, id: string, cambio: string, rol?: "anon") =>
  comoUsuario(db, quien, async () => (await db.query<{ id: string }>(
    `update public.products_services set ${cambio} where id = $1 returning id`, [id])).rows.length, rol);

const guardada = async (db: PGlite, id: string) => (await db.query<{ unidad_precio: string | null }>(
  "select unidad_precio from public.products_services where id = $1", [id])).rows[0]?.unidad_precio;

/** Las unidades de esa pagina, como las pide la web: { id: unidad }. */
const leer = (db: PGlite, quien: string | null, ids: (string | null)[] | null, rol?: "anon") =>
  comoUsuario(db, quien, async () => {
    const { rows } = await db.query<{ id: string; unidad_precio: string }>(
      "select * from public.unidades_de_precio($1::uuid[])", [ids]);
    assert.equal(new Set(rows.map((fila) => fila.id)).size, rows.length, "un renglon por publicacion");
    return Object.fromEntries(rows.map((fila) => [fila.id, fila.unidad_precio]));
  }, rol);

async function main() {
  const { check, terminar } = crearMarcador();
  const db = await base();
  const antes = await estado(db);
  const [vende, otra, admin] = [await nuevoVendedor(db), await nuevoVendedor(db), await nuevoPerfil(db)];
  await darRol(db, admin, "admin");
  const deAntes = await nuevoProducto(db, vende);

  /** Una publicacion de `quien` que se cobra asi. */
  const conUnidad = async (unidad: string | null, quien = vende) => {
    const id = await nuevoProducto(db, quien);
    await db.query("update public.products_services set unidad_precio = $2 where id = $1", [id, unidad]);
    return id;
  };

  await check("la migracion se aplica, y otra vez sobre si misma", async () => {
    await aplicar(db, MIGRACION);
    const despues = await estado(db);
    await aplicar(db, MIGRACION);
    assert.deepEqual(await estado(db), despues);
    // Solo agrega: la columna con sus permisos y la funcion. Ninguna otra funcion ni politica cambia.
    assert.deepEqual(despues.funciones.filter((f) => f.firma !== FUNCION), antes.funciones);
    const columna = "columna public.products_services.unidad_precio";
    assert.deepEqual(despues.permisos.filter((linea) => !antes.permisos.includes(linea)), [
      `${columna} anon:SELECT`, `${columna} authenticated:INSERT`, `${columna} authenticated:SELECT`, `${columna} authenticated:UPDATE`,
    ]);
    assert.deepEqual(antes.permisos.filter((linea) => !despues.permisos.includes(linea)), []);
    const nueva = despues.funciones.find((f) => f.firma === FUNCION);
    assert.equal(nueva?.permisos, "anon:EXECUTE authenticated:EXECUTE postgres:EXECUTE service_role:EXECUTE");
    assert.match(nueva?.forma ?? "", /^f s /, "corre con los permisos de quien llama, y solo lee");
  });

  await check("lo ya publicado se queda sin unidad", async () => {
    assert.equal(await guardada(db, deAntes), null);
    assert.deepEqual(await leer(db, null, [deAntes], "anon"), {});
  });

  await check("quien vende publica y edita con cualquiera de las seis, o con ninguna", async () => {
    assert.deepEqual([...UNIDADES_PRECIO], ["hora", "dia", "noche", "mes", "pieza", "kilo"]);
    for (const unidad of [...UNIDADES_PRECIO, null]) {
      const id = await comoUsuario(db, vende, async () => (await db.query<{ id: string }>(
        "insert into public.products_services (creador_id, titulo, precio, unidad_precio) values ($1, 'Cuarto', 2500, $2) returning id",
        [vende, unidad])).rows[0]!.id);
      assert.equal(await guardada(db, id), unidad);
      assert.equal(await editar(db, vende, id, "unidad_precio = 'mes'"), 1);
      assert.equal(await guardada(db, id), "mes");
      assert.equal(await editar(db, vende, id, "unidad_precio = null"), 1);
      assert.equal(await guardada(db, id), null);
    }
  });

  await check("otra palabra no entra", async () => {
    const id = await conUnidad("mes");
    for (const unidad of ["semana", "Mes", "", " mes", "por mes"]) {
      await esperaError(editar(db, vende, id, `unidad_precio = '${unidad}'`), /products_services_unidad_precio_check/, "23514");
    }
    assert.equal(await guardada(db, id), "mes");
  });

  await check("la de otra persona no se cambia, y sin cuenta no se escribe", async () => {
    const id = await conUnidad("mes");
    assert.equal(await editar(db, otra, id, "unidad_precio = 'hora'"), 0);
    await esperaError(editar(db, null, id, "unidad_precio = 'hora'", "anon"), /permission denied for table products_services/, "42501");
    await esperaError(comoUsuario(db, otra, () => db.query(
      "insert into public.products_services (creador_id, titulo, unidad_precio) values ($1, 'Ajena', 'mes')", [vende])),
      /row-level security policy/, "42501");
    assert.equal(await guardada(db, id), "mes");
  });

  await check("la web que no la conoce publica y edita igual, y no borra la que ya habia", async () => {
    const nueva = await comoUsuario(db, vende, async () => (await db.query<{ id: string }>(
      "insert into public.products_services (creador_id, titulo, precio) values ($1, 'Pan', 30) returning id", [vende])).rows[0]!.id);
    assert.equal(await guardada(db, nueva), null);
    const id = await conUnidad("mes");
    assert.equal(await editar(db, vende, id, "titulo = 'Cuarto amueblado', precio = 3000"), 1);
    // De precio fijo a cotizacion: no manda la unidad, y aun asi se guarda.
    assert.equal(await editar(db, vende, id, "modo_precio = 'cotizacion'"), 1);
    assert.equal(await guardada(db, id), "mes");
  });

  await check("una sola llamada trae las de toda la pagina, y solo las que tienen", async () => {
    const [mes, hora, sin, ajena] = [await conUnidad("mes"), await conUnidad("hora"), await conUnidad(null), await conUnidad("kilo", otra)];
    const esperadas = { [mes]: "mes", [hora]: "hora", [ajena]: "kilo" };
    // Repetidas, desconocidas o nulas no estorban.
    const pagina = [mes, hora, sin, ajena, mes, randomUUID(), null];
    assert.deepEqual(await leer(db, null, pagina, "anon"), esperadas);
    for (const quien of [vende, otra]) assert.deepEqual(await leer(db, quien, pagina), esperadas);
    for (const nada of [null, [], [null]]) assert.deepEqual(await leer(db, null, nada, "anon"), {});
  });

  await check("no enseña mas que la lista: lo que no puedes ver tampoco dice como se cobra", async () => {
    const [pausada, eliminada, oculta] = [await conUnidad("mes"), await conUnidad("mes"), await conUnidad("mes")];
    await db.query("update public.products_services set estatus = 'pausado' where id = $1", [pausada]);
    await db.query("update public.products_services set estatus = 'eliminado' where id = $1", [eliminada]);
    await db.query("update public.products_services set is_hidden = true where id = $1", [oculta]);
    const todas = [pausada, eliminada, oculta];
    /** Lo que esa persona alcanza a leer de la tabla con la misma politica. */
    const visibles = (quien: string | null, rol?: "anon") => comoUsuario(db, quien, async () => Object.fromEntries(
      (await db.query<{ id: string }>("select id from public.products_services where id = any ($1::uuid[])", [todas])).rows
        .map((fila) => [fila.id, "mes"])), rol);
    assert.deepEqual(await leer(db, null, todas, "anon"), {});
    assert.deepEqual(await leer(db, otra, todas), {});
    for (const quien of [vende, admin]) assert.deepEqual(await leer(db, quien, todas), await visibles(quien));
    assert.equal((await leer(db, vende, todas))[pausada], "mes", "quien vende ve la suya en pausa");
  });

  await check("de una lista enorme se leen las primeras mil", async () => {
    const [primera, ultima] = [await conUnidad("mes"), await conUnidad("mes")];
    const relleno = Array.from({ length: 999 }, () => randomUUID());
    assert.deepEqual(await leer(db, null, [primera, ...relleno, ultima], "anon"), { [primera]: "mes" });
    assert.deepEqual(await leer(db, null, [...relleno, ultima, primera], "anon"), { [ultima]: "mes" });
  });

  await check("la reversion quita la lectura y no lo que cada quien eligio, y se puede repetir", async () => {
    const id = await conUnidad("noche");
    await revertir(db, REVERSION);
    await revertir(db, REVERSION);
    const despues = await estado(db);
    assert.deepEqual(despues.funciones, antes.funciones);
    assert.deepEqual(despues.ledger, antes.ledger);
    assert.equal(await guardada(db, id), "noche");
    // La web sigue publicando y editando con la columna puesta.
    assert.equal(await editar(db, vende, id, "unidad_precio = 'dia'"), 1);
    await aplicar(db, MIGRACION);
    assert.deepEqual(await leer(db, null, [id], "anon"), { [id]: "dia" });
  });

  await check("si ya hay otra version de la funcion, se detiene sin tocarla", async () => {
    await db.exec(`drop function public.unidades_de_precio(uuid[]);
      create function public.unidades_de_precio(p_ids uuid[]) returns table (id uuid, unidad_precio text)
        language sql as $$ select null::uuid, null::text $$`);
    const conOtra = await estado(db);
    await esperaError(aplicar(db, MIGRACION), /^FRENO: unidades_de_precio ya existe con otro cuerpo/);
    assert.deepEqual(await estado(db), conOtra);
  });

  await check("si la columna ya existe con otra forma, no se da por buena", async () => {
    await db.exec(`drop function public.unidades_de_precio(uuid[]);
      alter table public.products_services drop constraint products_services_unidad_precio_check;
      alter table public.products_services add constraint products_services_unidad_precio_check check (unidad_precio <> '')`);
    await esperaError(aplicar(db, MIGRACION), /unidad_precio: la columna no quedó como debe/);
    assert.equal((await estado(db)).funciones.some((f) => f.firma === FUNCION), false);
  });

  await db.close();
  terminar();
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
