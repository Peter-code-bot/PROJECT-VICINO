/**
 * Cada oferta de una solicitud la leen quien la hizo y quien publicó la solicitud; los demás ven cuántas hay
 * (20261229000700 y 20261229000800).
 *
 * PostgreSQL en WASM (PGlite): sin red, cuentas ni claves reales. Las tablas y sus políticas salen de las migraciones que
 * las crearon, y cada llamada entra con el rol del cliente.
 *
 *   pnpm exec tsx scripts/test-ofertas-de-sus-dos-lados-sql.ts
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { bloquear, comoUsuario, esperaError, nuevoPerfil } from "./lib/pglite-comunidades";
import { aplicar, crearBaseModeracion, crearMarcador, deshaciendo, estado, leerDelRepo, revertir } from "./lib/pglite-moderacion";

const CONTEO = "supabase/migrations/20261229000700_contar_ofertas.sql";
const CONTEO_REVERSION = "docs/rollback/20261229000700_contar_ofertas_rollback.sql";
const LECTURA = "supabase/migrations/20261229000800_ofertas_de_sus_dos_lados.sql";
const LECTURA_REVERSION = "docs/rollback/20261229000800_ofertas_de_sus_dos_lados_rollback.sql";
const FUNCION = "public.contar_ofertas(uuid)";

/** Un trozo de una migración, o falla diciendo cuál se movió. */
function tramo(sql: string, desde: string, hasta: string): string {
  const inicio = sql.indexOf(desde);
  const fin = sql.indexOf(hasta, inicio);
  assert.ok(inicio >= 0 && fin >= 0, `ya no está en la migración: ${desde}`);
  return sql.slice(inicio, fin + hasta.length);
}

async function base(): Promise<PGlite> {
  const db = await crearBaseModeracion();
  const solicitudes = await leerDelRepo("supabase/migrations/20260710000001_purchase_requests.sql");
  const suspension = await leerDelRepo("supabase/migrations/20260912120000_suspension_impide_escribir.sql");
  const columnas = await leerDelRepo("supabase/migrations/20260827130000_lo_que_el_cliente_no_deberia_ver_ni_escribir.sql");
  const internas = await leerDelRepo("supabase/migrations/20261102120000_cuentas_internas.sql");
  const moderacion = await leerDelRepo("supabase/migrations/20260429120001_moderation_rls.sql");
  const bloqueos = await leerDelRepo("supabase/migrations/20260912100000_bloqueo_bidireccional_desde_helper.sql");
  for (const sql of [
    "create table if not exists public.categories (id uuid primary key);",
    // La base de moderacion no trae que perfiles ve cada quien, y las reglas de una solicitud lo preguntan.
    "grant select (id, is_hidden) on public.profiles to anon, authenticated;",
    tramo(moderacion, 'CREATE POLICY "block_aware_profiles_select"', "\n  );\n"),
    tramo(bloqueos, 'alter policy "block_aware_profiles_select"', "\n  );\n"),
    tramo(solicitudes, "DO $$ BEGIN\n  CREATE TYPE request_status", "END $$;"),
    tramo(solicitudes, "CREATE TABLE IF NOT EXISTS purchase_requests (", "\n);").replace("geography(POINT, 4326)", "point"),
    tramo(solicitudes, "CREATE TABLE IF NOT EXISTS purchase_request_categories (", "\n);"),
    tramo(solicitudes, "CREATE TABLE IF NOT EXISTS request_responses (", "\n);"),
    "grant select, insert, update, delete on public.purchase_requests, public.purchase_request_categories, public.request_responses to anon, authenticated;",
    tramo(solicitudes, "ALTER TABLE purchase_requests ENABLE ROW LEVEL SECURITY;", "ON request_responses\n  FOR DELETE USING (seller_id = auth.uid());"),
    tramo(suspension, 'alter policy "purchase_requests_insert"', "-- 4. reviews"),
    tramo(columnas, "REVOKE INSERT, UPDATE, DELETE ON public.purchase_requests FROM anon;", "ON public.purchase_requests TO anon, authenticated;"),
    tramo(internas, "DROP POLICY IF EXISTS purchase_requests_select", "\n  );\n"),
  ]) await db.exec(sql);
  await aplicar(db, "supabase/migrations/20261222210000_editar_oferta_como_ofertar.sql");
  return db;
}

async function nuevaSolicitud(db: PGlite, dueno: string, estatus: "open" | "closed" = "open"): Promise<string> {
  const id = randomUUID();
  await db.query(
    "insert into public.purchase_requests (id, buyer_id, title, status, expires_at) values ($1, $2, 'Busco silla', $3, now() + interval '3 days')",
    [id, dueno, estatus],
  );
  return id;
}

/** Como lo manda la página: escribe la oferta y pide de vuelta lo que guardó. */
const ofertar = (db: PGlite, quien: string, solicitud: string, texto = "Te la llevo hoy") =>
  comoUsuario(db, quien, async () => (await db.query<{ message_offer: string }>(
    "insert into public.request_responses (request_id, seller_id, message_offer, price_offer) values ($1, $2, $3, 450) returning message_offer",
    [solicitud, quien, texto])).rows);

/** De quién son las ofertas que esa persona alcanza a leer en una solicitud. */
const lee = (db: PGlite, quien: string | null, solicitud: string) =>
  comoUsuario(db, quien, async () => (await db.query<{ seller_id: string }>(
    "select seller_id from public.request_responses where request_id = $1 order by created_at", [solicitud])).rows.map((f) => f.seller_id),
  quien ? "authenticated" : "anon");

const contar = (db: PGlite, quien: string, solicitud: string | null) =>
  comoUsuario(db, quien, async () => (await db.query<{ n: number }>("select public.contar_ofertas($1) as n", [solicitud])).rows[0]?.n);

async function main() {
  const { check, terminar } = crearMarcador();
  const db = await base();
  const [duena, beto, caro, visita, oculta] = [
    await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db)];
  const [silla, cerrada] = [await nuevaSolicitud(db, duena), await nuevaSolicitud(db, duena)];
  for (const quien of [beto, caro, oculta]) await ofertar(db, quien, silla);
  await ofertar(db, beto, cerrada);
  await db.query("update public.purchase_requests set status = 'closed' where id = $1", [cerrada]);
  await db.query("update public.profiles set is_hidden = true where id = $1", [oculta]);
  const antes = await estado(db);

  await check("sin la función que cuenta, la lectura no cambia", async () => {
    await esperaError(aplicar(db, LECTURA), /FRENO: falta 20261229000700_contar_ofertas/, "P0001");
    assert.deepEqual(await estado(db), antes);
    assert.equal((await lee(db, visita, silla)).length, 3, "hasta aquí, quien abre una solicitud lee las de todos");
  });

  await check("la función se aplica, y otra vez sobre sí misma; no agrega nada más", async () => {
    await aplicar(db, CONTEO);
    const despues = await estado(db);
    await aplicar(db, CONTEO);
    assert.deepEqual(await estado(db), despues);
    assert.deepEqual(despues.funciones.filter((f) => f.firma !== FUNCION), antes.funciones);
    assert.deepEqual(despues.permisos, antes.permisos);
    const nueva = despues.funciones.find((f) => f.firma === FUNCION);
    assert.equal(nueva?.permisos, "authenticated:EXECUTE postgres:EXECUTE service_role:EXECUTE");
    assert.equal(nueva?.forma, 't s search_path="" p_solicitud uuid integer', "solo lee, y contesta un número");
  });

  await check("no pisa una versión posterior de la función", async () => {
    await db.exec("begin; create or replace function public.contar_ofertas(p_solicitud uuid) returns integer language sql as 'select 7';");
    try {
      await assert.rejects(db.exec(await leerDelRepo(CONTEO)), /FRENO: contar_ofertas ya existe con otro cuerpo/);
    } finally {
      await db.exec("rollback");
    }
  });

  const conConteo = await estado(db);

  await check("la lectura se aplica, y otra vez sobre sí misma; solo cambia quién lee las ofertas", async () => {
    await aplicar(db, LECTURA);
    const despues = await estado(db);
    await aplicar(db, LECTURA);
    assert.deepEqual(await estado(db), despues);
    assert.deepEqual(despues.funciones, conConteo.funciones);
    const [vieja, ...otrasViejas] = conConteo.permisos.filter((linea) => !despues.permisos.includes(linea));
    const [nueva, ...otrasNuevas] = despues.permisos.filter((linea) => !conConteo.permisos.includes(linea));
    assert.match(vieja ?? "", /^politica request_responses\.request_responses_select SELECT \{public\} using /);
    assert.match(nueva ?? "", /^politica request_responses\.request_responses_select SELECT \{authenticated\} using /);
    assert.deepEqual([otrasViejas, otrasNuevas], [[], []]);
  });

  await check("quien publicó las lee todas; quien ofertó, la suya; los demás, ninguna", async () => {
    assert.deepEqual((await lee(db, duena, silla)).sort(), [beto, caro, oculta].sort());
    assert.deepEqual(await lee(db, beto, silla), [beto]);
    assert.deepEqual(await lee(db, caro, silla), [caro]);
    assert.deepEqual(await lee(db, visita, silla), []);
    assert.deepEqual(await lee(db, null, silla), []);
  });

  await check("cerrada la solicitud, igual: la conservan sus dos lados", async () => {
    assert.deepEqual(await lee(db, duena, cerrada), [beto]);
    assert.deepEqual(await lee(db, beto, cerrada), [beto]);
    assert.deepEqual(await lee(db, caro, cerrada), []);
  });

  await check("cualquiera con cuenta ve cuántas hay, sin las de una cuenta que ya no se ve", async () => {
    for (const quien of [duena, beto, visita]) {
      assert.equal(await contar(db, quien, silla), 2);
      assert.equal(await contar(db, quien, randomUUID()), 0);
      assert.equal(await contar(db, quien, null), 0);
    }
    await esperaError(comoUsuario(db, null, () => db.query("select public.contar_ofertas($1)", [silla]), "anon"), /permission denied/, "42501");
  });

  await check("con un bloqueo, en cualquier sentido, quien publicó ya no lee la oferta de la otra cuenta", () => deshaciendo(db, async () => {
    await bloquear(db, duena, beto);
    await bloquear(db, caro, duena);
    assert.deepEqual(await lee(db, duena, silla), [oculta]);
    // La propia no depende del bloqueo.
    assert.deepEqual(await lee(db, beto, silla), [beto]);
    assert.deepEqual(await lee(db, caro, silla), [caro]);
  }));

  await check("hacer, editar y quitar una oferta quedan igual: cada quien la suya", async () => {
    assert.deepEqual(await ofertar(db, visita, silla, "Tengo otra"), [{ message_offer: "Tengo otra" }], "la página recibe lo que guardó");
    await esperaError(ofertar(db, visita, silla), /duplicate key/, "23505");
    await esperaError(ofertar(db, duena, silla), /row-level security/, "42501");
    await esperaError(ofertar(db, caro, cerrada), /row-level security/, "42501");
    const cambiar = (quien: string, de: string) => comoUsuario(db, quien, async () => (await db.query(
      "update public.request_responses set message_offer = 'Más barata' where request_id = $1 and seller_id = $2 returning id", [silla, de])).rows.length);
    const quitar = (quien: string, de: string) => comoUsuario(db, quien, async () => (await db.query(
      "delete from public.request_responses where request_id = $1 and seller_id = $2 returning id", [silla, de])).rows.length);
    assert.equal(await cambiar(visita, visita), 1);
    for (const quien of [duena, beto]) assert.deepEqual([await cambiar(quien, visita), await quitar(quien, visita)], [0, 0]);
    assert.equal(await quitar(visita, visita), 1);
    assert.equal(await contar(db, visita, silla), 2);
  });

  await check("la reversión de la lectura la deja como estaba", async () => {
    await revertir(db, LECTURA_REVERSION);
    assert.deepEqual(await estado(db), conConteo);
    assert.equal((await lee(db, visita, silla)).length, 3);
  });

  await check("la reversión de la función la quita", async () => {
    await revertir(db, CONTEO_REVERSION);
    assert.deepEqual(await estado(db), antes);
  });

  await db.close();
  terminar();
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
