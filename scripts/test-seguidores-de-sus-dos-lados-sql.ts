/**
 * Quién sigue a quién lo leen quien sigue y la tienda; los números los ve cualquiera (20261229000600).
 *
 * PostgreSQL en WASM (PGlite): sin red, cuentas ni claves reales. La tabla y sus políticas salen de la migración que la
 * creó, y cada llamada entra con el rol del cliente.
 *
 *   pnpm exec tsx scripts/test-seguidores-de-sus-dos-lados-sql.ts
 */
import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";
import { comoUsuario, esperaError, nuevoPerfil } from "./lib/pglite-comunidades";
import { aplicar, crearBaseModeracion, crearMarcador, estado, leerDelRepo, revertir } from "./lib/pglite-moderacion";

const CONTEO = "supabase/migrations/20261229000500_contar_seguidores.sql";
const MIGRACION = "supabase/migrations/20261229000600_seguidores_de_sus_dos_lados.sql";
const REVERSION = "docs/rollback/20261229000600_seguidores_de_sus_dos_lados_rollback.sql";

/** Los que quien no tiene cuenta deja de tener: con los que nace una tabla en Supabase, ya sin TRUNCATE (20260826360000). */
const PERMISOS = ["DELETE", "INSERT", "MAINTAIN", "REFERENCES", "SELECT", "TRIGGER", "UPDATE"];

async function base(): Promise<PGlite> {
  const db = await crearBaseModeracion();
  await db.exec(await leerDelRepo("supabase/migrations/20260528000005_store_follows.sql"));
  await db.exec("revoke truncate on public.store_follows from anon, authenticated;");
  return db;
}

type Seguimiento = { follower_id: string; store_id: string };

/** Los renglones que esa persona alcanza a leer. */
const lee = (db: PGlite, quien: string) =>
  comoUsuario(db, quien, async () => (await db.query<Seguimiento>("select follower_id, store_id from public.store_follows")).rows);

const seguir = (db: PGlite, quien: string, tienda: string, como = quien) =>
  comoUsuario(db, como, () => db.query("insert into public.store_follows (follower_id, store_id) values ($1, $2)", [quien, tienda]));

/** Lo que manda la web al dejar de seguir. Devuelve cuántos se fueron. */
const dejar = (db: PGlite, quien: string, tienda: string, como = quien) =>
  comoUsuario(db, como, async () => (await db.query(
    "delete from public.store_follows where follower_id = $1 and store_id = $2", [quien, tienda])).affectedRows ?? 0);

const ordenados = (filas: Seguimiento[]) => filas.map((f) => `${f.follower_id} ${f.store_id}`).sort();

async function main() {
  const { check, terminar } = crearMarcador();
  const db = await base();
  const [ana, beto, caro, visita] = [await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db)];

  await check("sin la función que cuenta no se aplica", async () => {
    const antes = await estado(db);
    await esperaError(aplicar(db, MIGRACION), /FRENO: falta 20261229000500_contar_seguidores/, "P0001");
    assert.deepEqual(await estado(db), antes);
  });

  await aplicar(db, CONTEO);
  const antes = await estado(db);

  await check("se aplica, y otra vez sobre sí misma; solo cambia quién lee la lista", async () => {
    await aplicar(db, MIGRACION);
    const despues = await estado(db);
    await aplicar(db, MIGRACION);
    assert.deepEqual(await estado(db), despues);
    assert.deepEqual(despues.funciones, antes.funciones);
    assert.deepEqual(antes.permisos.filter((linea) => !despues.permisos.includes(linea)), [
      "politica store_follows.Anyone can view store follows SELECT {public} using true check ",
      ...PERMISOS.map((permiso) => `tabla public.store_follows anon:${permiso}`),
    ]);
    const nuevas = despues.permisos.filter((linea) => !antes.permisos.includes(linea));
    assert.equal(nuevas.length, 1);
    assert.match(nuevas[0]!, /^politica store_follows\.Each side can view its store follows SELECT \{authenticated\} using /);
  });

  await check("cada quien ve a quién sigue y quién sigue a su tienda, y nada más", async () => {
    await seguir(db, beto, ana);
    await seguir(db, caro, ana);
    await seguir(db, ana, beto);
    assert.deepEqual(ordenados(await lee(db, ana)), ordenados([
      { follower_id: beto, store_id: ana }, { follower_id: caro, store_id: ana }, { follower_id: ana, store_id: beto }]));
    assert.deepEqual(ordenados(await lee(db, beto)), ordenados([{ follower_id: beto, store_id: ana }, { follower_id: ana, store_id: beto }]));
    assert.deepEqual(await lee(db, caro), [{ follower_id: caro, store_id: ana }]);
    assert.deepEqual(await lee(db, visita), []);
  });

  await check("los números siguen saliendo iguales para cualquiera, con cuenta o sin ella", async () => {
    for (const [quien, rol] of [[null, "anon"], [visita, "authenticated"], [ana, "authenticated"]] as const) {
      const { rows } = await comoUsuario(db, quien, () => db.query("select * from public.contar_seguidores($1)", [ana]), rol);
      assert.deepEqual(rows, [{ seguidores: 2, siguiendo: 1 }]);
    }
  });

  await check("seguir y dejar de seguir, como siempre: cada quien lo suyo", async () => {
    await seguir(db, visita, ana);
    assert.deepEqual(await lee(db, visita), [{ follower_id: visita, store_id: ana }]);
    await esperaError(seguir(db, visita, ana), /duplicate key/, "23505");
    await esperaError(seguir(db, caro, beto, visita), /row-level security/, "42501");
    // Ni quien visita ni la tienda quitan a quien la sigue.
    assert.equal(await dejar(db, caro, ana, visita), 0);
    assert.equal(await dejar(db, caro, ana, ana), 0);
    assert.equal(await dejar(db, visita, ana), 1);
    assert.deepEqual(await lee(db, visita), []);
  });

  await check("«Siguiendo» trae las tiendas de quien pregunta", async () => {
    const { rows } = await comoUsuario(db, ana, () => db.query("select store_id from public.store_follows where follower_id = $1", [ana]));
    assert.deepEqual(rows, [{ store_id: beto }]);
  });

  await check("sin cuenta no se lee ni se escribe", async () => {
    for (const sql of ["select 1 from public.store_follows", "insert into public.store_follows (follower_id, store_id) values (gen_random_uuid(), gen_random_uuid())", "delete from public.store_follows"]) {
      await esperaError(comoUsuario(db, null, () => db.query(sql), "anon"), /permission denied for table store_follows/, "42501");
    }
  });

  await check("la reversión deja todo como estaba", async () => {
    await revertir(db, REVERSION);
    assert.deepEqual(await estado(db), antes);
    assert.equal((await lee(db, visita)).length, 3);
  });

  await db.close();
  terminar();
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
