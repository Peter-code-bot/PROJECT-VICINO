/**
 * Lo que sigue en Descubrir después de las primeras 30 comunidades (20261231003600), con las funciones REALES de
 * comunidades cargadas en PGlite (scripts/lib/pglite-comunidades.ts). El arnés no trae PostGIS: aquí se le agrega su
 * operador <->, con la distancia entre puntos.
 *
 * Correr: pnpm exec tsx --test scripts/test-comunidades-descubrir-mas-sql.ts
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { bloquear, comoUsuario, crearBaseConOrganizadores, esperaError, nuevaComunidad, nuevoMiembro,
  nuevoPerfil } from "./lib/pglite-comunidades";
import { aplicar, bloque, conOtraLinea, definicion, foto, revertir, sinDejarHuella, sola } from "./lib/probar-migracion";

const MIGRACION = "supabase/migrations/20261231003600_comunidades_descubrir_mas.sql";
const REVERSION = "docs/rollback/20261231003600_comunidades_descubrir_mas_rollback.sql";
const MAS = "public.descubrir_mas_comunidades(double precision,double precision,integer)";
const PRIMERAS = "public.descubrir_comunidades(double precision,double precision,integer)";
const AQUI = [19.04, -98.2] as const;

interface Cercana { id: string; nombre: string; distancia_m: number; soy_miembro: boolean; foto_path: string | null }

let db: PGlite;
let antes: string[];
before(async () => {
  db = await crearBaseConOrganizadores();
  await db.exec("create operator public.<-> (leftarg = point, rightarg = point, function = point_distance)");
  antes = await foto(db);
  await aplicar(db, MIGRACION);
});
after(async () => { await db?.close(); });

const primeras = async (u: string) =>
  (await comoUsuario(db, u, () => db.query<Cercana>("select * from public.descubrir_comunidades($1, $2, 30)", [...AQUI]))).rows;
const siguientes = async (u: string | null, desde: number | null, donde: readonly (number | null)[] = AQUI, rol?: "anon") =>
  (await comoUsuario(db, u, () => db.query<Cercana>("select * from public.descubrir_mas_comunidades($1, $2, $3)", [...donde, desde]), rol)).rows;
/** Una comunidad a tantos metros de aquí. */
async function fundar(nombre: string, metros: number, opciones: { privada?: boolean; oculta?: boolean; archivada?: boolean } = {}) {
  const duena = await nuevoPerfil(db);
  const id = await nuevaComunidad(db, duena, opciones);
  await db.query("update public.communities set nombre = $2, centro = point(-98.2, $3)::public.geography where id = $1",
    [id, nombre, 19.04 + metros / 111000]);
  return { id, duena };
}

test("de página en página salen todas, una sola vez y de cerca a lejos; las que no tocan, no", async () => {
  await sinDejarHuella(db, async () => {
    const ana = await nuevoPerfil(db);
    for (let n = 1; n <= 65; n += 1) await fundar(`Barrio ${n}`, n * 50);
    await fundar("oculta", 10, { oculta: true });
    await fundar("archivada", 10, { archivada: true });
    await fundar("lejos", 6000);
    const mia = await fundar("la mia", 10);
    await nuevoMiembro(db, mia.id, ana);
    const deQuienMeBloqueo = await fundar("bloqueada", 10);
    await bloquear(db, deQuienMeBloqueo.duena, ana);
    const privada = await fundar("privada", 3300, { privada: true });
    await db.query("update public.communities set foto_path = id::text || '/' || gen_random_uuid() || '/' || gen_random_uuid() || '.webp' where id = $1", [privada.id]);

    const uno = await primeras(ana);
    const dos = await siguientes(ana, uno.length);
    const tres = await siguientes(ana, uno.length + dos.length);
    assert.deepEqual([uno.length, dos.length, tres.length], [30, 30, 6]);
    assert.deepEqual([...uno, ...dos, ...tres].map((c) => c.nombre), [...Array.from({ length: 65 }, (_, i) => `Barrio ${i + 1}`), "privada"]);
    assert.equal(tres.at(-1)?.foto_path, null, "de una privada no sale la foto");
    assert.deepEqual(await siguientes(ana, 66), []);
    // Desde el principio contesta lo mismo que la primera página, con las mismas columnas.
    assert.deepEqual(await siguientes(ana, 0), uno);
  });
});

test("no pasa de 300 saltadas, y pide sesión y datos válidos", async () => {
  await sinDejarHuella(db, async () => {
    const ana = await nuevoPerfil(db);
    await fundar("Barrio", 50);
    assert.equal((await siguientes(ana, 0)).length, 1);
    assert.deepEqual(await siguientes(ana, 300), []);
  });
  const ana = await nuevoPerfil(db);
  await esperaError(siguientes(null, 0), /Necesitas iniciar sesion/, "42501");
  await esperaError(siguientes(null, 0, AQUI, "anon"), /permission denied/, "42501");
  for (const desde of [null, -1]) await esperaError(siguientes(ana, desde), /Faltan datos/, "22023");
  for (const donde of [[null, -98], [19, null], [91, -98], [19, 181], [Number.NaN, -98]]) {
    await esperaError(siguientes(ana, 0, donde), /Ubicacion invalida/, "22023");
  }
});

test("solo se agrega esa; se aplica dos veces y se revierte dos veces", async () => {
  const con = await foto(db);
  const nuevas = con.filter((f) => !antes.includes(f)).map((f) => f.split(" | ")[0]);
  assert.deepEqual(nuevas, ["descubrir_mas_comunidades(double precision,double precision,integer)"]);
  assert.equal(sola((await db.query<{ iguales: boolean }>(
    "select pg_get_function_result($1::regprocedure) = pg_get_function_result($2::regprocedure) as iguales", [MAS, PRIMERAS])).rows).iguales, true);
  await aplicar(db, MIGRACION);
  assert.deepEqual(await foto(db), con);
  await db.exec("create schema if not exists supabase_migrations; create table if not exists supabase_migrations.schema_migrations (version text primary key)");
  await db.query("insert into supabase_migrations.schema_migrations values ('20261231003600'), ('20261231003500') on conflict do nothing");
  await revertir(db, REVERSION);
  await revertir(db, REVERSION);
  assert.deepEqual(await foto(db), antes);
  assert.deepEqual((await db.query("select version from supabase_migrations.schema_migrations")).rows, [{ version: "20261231003500" }]);
  await aplicar(db, MIGRACION);
  assert.deepEqual(await foto(db), con);
});

test("el freno para si es otra, y la migración no lleva palabras que borran", async () => {
  const freno = await bloque(MIGRACION, "freno");
  await sinDejarHuella(db, async () => {
    await db.exec(conOtraLinea(await definicion(db, MAS)));
    await esperaError(db.exec(freno), /FRENO: .* no es la conocida/);
  });
  assert.doesNotMatch(await readFile(MIGRACION, "utf8"), /delete|drop|truncate/i);
});
