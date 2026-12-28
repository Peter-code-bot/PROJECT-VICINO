/**
 * Una publicacion se elimina cambiando su estado, y su fila se queda (20261223130000).
 *
 * PostgreSQL en WASM (PGlite): sin red, cuentas ni claves reales. Las politicas de
 * products_services salen de las migraciones que las dejaron asi, en orden, y los permisos son los
 * de produccion (leidos el 22-dic-2026). Lo de la app entra con el rol del cliente, y la baja de
 * una cuenta corre con el delete_user_data vigente.
 *
 *   pnpm exec tsx scripts/test-publicaciones-se-eliminan-por-estado-sql.ts
 */
import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import path from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { comoUsuario, darRol, esperaError, extraerFuncion, nuevoPerfil } from "./lib/pglite-comunidades";
import { aplicar, crearBaseModeracion, crearMarcador, estado, leerDelRepo, nuevoProducto, revertir } from "./lib/pglite-moderacion";

const MIGRACION = "supabase/migrations/20261223130000_publicaciones_se_eliminan_por_estado.sql";
const REVERSION = "docs/rollback/20261223130000_publicaciones_se_eliminan_por_estado_rollback.sql";
const POLITICA = "Sellers can delete own products";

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
      add column titulo text, add column estatus public.listing_status not null default 'disponible';
    alter table public.products_services enable row level security;
    grant select (id, creador_id, titulo, estatus, is_hidden) on public.products_services to anon, authenticated;
    grant insert, delete on public.products_services to authenticated;
    grant update (titulo, estatus) on public.products_services to authenticated;
    -- Lo que leen esas politicas de cada perfil.
    grant select (id, es_vendedor, is_hidden) on public.profiles to anon, authenticated;
    create policy "perfiles visibles" on public.profiles for select using (true);`);
  for (const politica of await politicasDePublicaciones()) await db.exec(politica);

  // La baja vigente. Las dos piezas de pagos que llama tienen su propia prueba.
  const baja = extraerFuncion(await migracion("20261217090500_pagos_cambios_venta_y_chat.sql"), "public.delete_user_data");
  assert.ok(baja, "20261217090500 ya no define delete_user_data");
  await db.exec(`
    create function public.pagos_bloquea_baja(p_user uuid) returns boolean language sql as $$ select false $$;
    create function public.pagos_anonimizar_usuario(p_user uuid) returns integer language sql as $$ select 0 $$;
    ${baja}`);
  return db;
}

async function nuevoVendedor(db: PGlite): Promise<string> {
  const id = await nuevoPerfil(db);
  await db.query("update public.profiles set es_vendedor = true where id = $1", [id]);
  return id;
}

const estatusDe = async (db: PGlite, id: string): Promise<string | undefined> =>
  (await db.query<{ e: string }>("select estatus::text as e from public.products_services where id = $1", [id])).rows[0]?.e;

/** Quita la fila con el rol de esa persona. Devuelve cuantas toco. */
const quitarFila = (db: PGlite, id: string, quien: string | null, rol?: "anon" | "service_role") =>
  comoUsuario(db, quien, async () =>
    (await db.query("delete from public.products_services where id = $1", [id])).affectedRows, rol);

/** Lo que manda deleteProduct (app/(marketplace)/vender/actions.ts). */
const eliminarDesdeLaApp = (db: PGlite, id: string, quien: string) =>
  comoUsuario(db, quien, async () => (await db.query<{ id: string }>(
    "update public.products_services set estatus = 'eliminado' where id = $1 and creador_id = $2 returning id",
    [id, quien])).rows.length);

async function main() {
  const { check, terminar } = crearMarcador();
  const db = await base();
  const antes = await estado(db);
  const [vende, otra, admin] = [await nuevoVendedor(db), await nuevoVendedor(db), await nuevoPerfil(db)];
  await darRol(db, admin, "admin");

  await check("la migracion se aplica, y otra vez sobre si misma", async () => {
    await aplicar(db, MIGRACION);
    const despues = await estado(db);
    await aplicar(db, MIGRACION);
    assert.deepEqual(await estado(db), despues);
  });

  await check("con la sesion nadie quita la fila de una publicacion", async () => {
    const propia = await nuevoProducto(db, vende);
    for (const quien of [vende, otra, admin]) {
      await esperaError(quitarFila(db, propia, quien), /permission denied for table products_services/, "42501");
    }
    await esperaError(quitarFila(db, propia, null, "anon"), /permission denied for table products_services/, "42501");
    assert.equal(await estatusDe(db, propia), "disponible");
  });

  await check("eliminar desde la app cambia el estado, y solo quien la publico", async () => {
    const propia = await nuevoProducto(db, vende);
    assert.equal(await eliminarDesdeLaApp(db, propia, otra), 0);
    assert.equal(await estatusDe(db, propia), "disponible");
    assert.equal(await eliminarDesdeLaApp(db, propia, vende), 1);
    assert.equal(await estatusDe(db, propia), "eliminado");
  });

  await check("publicar, editar, pausar y volver a mostrar siguen igual", async () => {
    await comoUsuario(db, vende, async () => {
      const { rows } = await db.query<{ id: string }>(
        "insert into public.products_services (creador_id, titulo) values ($1, 'Pan de muerto') returning id", [vende]);
      for (const cambio of ["titulo = 'Pan de feria'", "estatus = 'pausado'", "estatus = 'disponible'"]) {
        assert.equal((await db.query(`update public.products_services set ${cambio} where id = $1`, [rows[0]!.id])).affectedRows, 1, cambio);
      }
    });
  });

  await check("la baja de una cuenta se lleva sus publicaciones, y solo las suyas", async () => {
    const seVa = await nuevoVendedor(db);
    const [suya, eliminada, ajena] = [await nuevoProducto(db, seVa), await nuevoProducto(db, seVa), await nuevoProducto(db, otra)];
    await eliminarDesdeLaApp(db, eliminada, seVa);
    await comoUsuario(db, null, () => db.query("select public.delete_user_data($1)", [seVa]), "service_role");
    assert.deepEqual([await estatusDe(db, suya), await estatusDe(db, eliminada)], [undefined, undefined]);
    assert.equal(await estatusDe(db, ajena), "disponible");
  });

  await check("el servidor conserva sus permisos", async () => {
    assert.equal(await quitarFila(db, await nuevoProducto(db, vende), null, "service_role"), 1);
  });

  await check("aunque el permiso volviera a darse, la politica no deja pasar a nadie", async () => {
    const propia = await nuevoProducto(db, vende);
    await db.exec("grant delete on public.products_services to authenticated");
    assert.equal(await quitarFila(db, propia, vende), 0);
    assert.equal(await estatusDe(db, propia), "disponible");
    await db.exec("revoke delete on public.products_services from authenticated");
  });

  await check("la reversion deja permisos, politicas y registro como estaban, y se puede repetir", async () => {
    await revertir(db, REVERSION);
    await revertir(db, REVERSION);
    assert.deepEqual(await estado(db), antes);
  });

  await check("si las politicas no son las que se esperaban, no se aplica nada", async () => {
    await db.exec(`create policy "otra" on public.products_services for delete to authenticated using (false)`);
    const conOtra = await estado(db);
    await esperaError(aplicar(db, MIGRACION), /las politicas de borrado de products_services no son las que se esperaban/);
    assert.deepEqual(await estado(db), conOtra);
    await db.exec(`alter policy "otra" on public.products_services rename to "otra mas"; drop policy "${POLITICA}" on public.products_services`);
    await esperaError(aplicar(db, MIGRACION), /las politicas de borrado de products_services no son las que se esperaban/);
  });

  await db.close();
  terminar();
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
