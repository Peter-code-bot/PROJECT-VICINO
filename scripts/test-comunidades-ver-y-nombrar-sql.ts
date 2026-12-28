/**
 * Quién ve una publicación de una comunidad y qué se le contesta a quien intenta nombrar moderadores (20261231002200), con las
 * funciones REALES de comunidades cargadas en PGlite (scripts/lib/pglite-comunidades.ts).
 *
 * Correr: pnpm exec tsx --test scripts/test-comunidades-ver-y-nombrar-sql.ts
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { bloquear, comoUsuario, crearBaseConOrganizadores, esperaError, extraerFuncion, nuevaComunidad, nuevoMiembro,
  nuevoPerfil } from "./lib/pglite-comunidades";
import { nuevaPublicacion } from "./lib/pglite-moderacion";
import { aplicar, comentar, conOtraLinea, definicion, foto, revertir, sinDejarHuella, sola } from "./lib/probar-migracion";

const NOMBRE = "20261231002200_comunidades_ver_y_nombrar";
const MIGRACION = `supabase/migrations/${NOMBRE}.sql`;
const REVERSION = `docs/rollback/${NOMBRE}_rollback.sql`;
const VER = "public.puedo_ver_publicacion(uuid)";
const NOMBRAR = "public.nombrar_moderador_comunidad(uuid, uuid)";

let db: PGlite;
let antes: string[];
let despues: string[];
before(async () => {
  db = await crearBaseConOrganizadores();
  await comentar(db, VER, "supabase/migrations/20260912230000_comunidades_visibilidad_solicitudes_moderadores_centro.sql");
  // El hilo no lo trae el arnes: sale de la migracion que lo dejo como esta.
  const hilo = extraerFuncion(await readFile("supabase/migrations/20260916140000_comunidades_sin_limites_y_con_imagenes.sql", "utf8"),
    "public.comentarios_de_publicacion");
  assert.ok(hilo);
  await db.exec(hilo);
  await db.exec("create schema supabase_migrations; create table supabase_migrations.schema_migrations (version text primary key)");
  antes = await foto(db);
  await aplicar(db, MIGRACION);
  despues = await foto(db);
});
after(async () => { await db?.close(); });

const personas = async (n: number) => Promise.all(Array.from({ length: n }, () => nuevoPerfil(db)));
const como = <T>(u: string, sql: string, params: unknown[]) => comoUsuario(db, u, async () => (await db.query<T>(sql, params)).rows);
const ve = async (u: string, post: string) => sola(await como<{ v: boolean }>(u, "select public.puedo_ver_publicacion($1) as v", [post])).v;
/** Lo que abre el muro de la comunidad: con él se compara. */
const veElMuro = (u: string, comunidad: string) => como(u, "select id from public.feed_muro_comunidad($1)", [comunidad]).then(
  (filas) => filas.length > 0, () => false);

test("sin ser miembro, una publicación se ve con la misma regla que el muro de su comunidad", async () => {
  const [duena, autora, visita, bloqueada, bloqueadora] = await personas(5) as [string, string, string, string, string];
  await bloquear(db, duena, bloqueada);
  await bloquear(db, bloqueadora, duena);
  const publica = await nuevaComunidad(db, duena);
  const privada = await nuevaComunidad(db, duena, { privada: true });
  for (const comunidad of [publica, privada]) {
    await nuevoMiembro(db, comunidad, autora);
    const post = await nuevaPublicacion(db, comunidad, autora);
    for (const [quien, puede] of [[visita, comunidad === publica], [bloqueada, false], [bloqueadora, false], [autora, true], [duena, true]] as const) {
      assert.equal(await ve(quien, post), puede);
      assert.equal(await veElMuro(quien, comunidad), puede);
    }
  }
});

test("el hilo de una publicación sigue esa regla", async () => {
  const [duena, autora, visita, bloqueada] = await personas(4) as [string, string, string, string];
  await bloquear(db, duena, bloqueada);
  const comunidad = await nuevaComunidad(db, duena);
  await nuevoMiembro(db, comunidad, autora);
  const post = await nuevaPublicacion(db, comunidad, autora);
  await db.query("insert into public.community_posts (community_id, author_id, cuerpo, parent_post_id) values ($1, $2, 'Un comentario', $3)", [comunidad, autora, post]);
  const hilo = async (u: string) => (await como(u, "select id from public.comentarios_de_publicacion($1)", [post])).length;
  assert.equal(await hilo(visita), 1);
  assert.equal(await hilo(bloqueada), 0);
});

test("a los miembros no les cambia, ni en una comunidad sin nadie al mando; con quien escribió, tampoco", async () => {
  const [duena, autora, miembro, visita, vetada] = await personas(5) as [string, string, string, string, string];
  const comunidad = await nuevaComunidad(db, duena);
  for (const u of [autora, miembro]) await nuevoMiembro(db, comunidad, u);
  const post = await nuevaPublicacion(db, comunidad, autora);
  await bloquear(db, duena, miembro);
  // Al bloquear, la base pudo haberlo sacado: se deja dentro, que es lo que se compara.
  await nuevoMiembro(db, comunidad, miembro);
  assert.equal(await ve(miembro, post), true);
  await bloquear(db, autora, vetada);
  assert.equal(await ve(vetada, post), false);
  await sinDejarHuella(db, async () => {
    await db.query("update public.communities set owner_id = null where id = $1", [comunidad]);
    assert.equal(await ve(visita, post), true);
  });
  for (const cambio of ["is_hidden = true", "archived_at = now()"]) {
    await sinDejarHuella(db, async () => {
      await db.exec(`update public.communities set ${cambio} where id = '${comunidad}'`);
      assert.equal(await ve(visita, post), false, cambio);
    });
  }
});

test("quien no administra recibe siempre la misma respuesta, nombre a quien nombre", async () => {
  const [duena, moderadora, miembro, visita] = await personas(4) as [string, string, string, string];
  const comunidad = await nuevaComunidad(db, duena);
  await nuevoMiembro(db, comunidad, moderadora, "moderator");
  await nuevoMiembro(db, comunidad, miembro);
  const nombrar = (u: string, persona: string | null) => como<{ r: { role: string; moderadores_count: number } }>(
    u, "select public.nombrar_moderador_comunidad($1, $2) as r", [comunidad, persona]);
  const roles = async () => (await db.query("select user_id, role, left_at from public.community_members where community_id = $1 order by user_id", [comunidad])).rows;
  const igual = await roles();
  for (const quien of [moderadora, miembro, visita]) {
    for (const persona of [quien, miembro, duena, visita]) {
      await esperaError(nombrar(quien, persona), /^Solo quien administra la comunidad puede nombrar moderadores\.$/, "42501");
    }
  }
  await esperaError(nombrar(duena, duena), /^Quien manda ya modera\.$/, "22023");
  await esperaError(nombrar(duena, visita), /^Esa persona no es miembro de la comunidad\.$/, "P0002");
  await esperaError(nombrar(duena, null), /^Faltan datos\.$/, "22023");
  assert.deepEqual(await roles(), igual);
  const { r } = sola(await nombrar(duena, miembro));
  assert.deepEqual([r.role, r.moderadores_count], ["moderator", 2]);
});

test("sobre una versión que no conoce se detiene sin cambiar nada", async () => {
  await revertir(db, REVERSION);
  for (const [firma, otra] of [
    [NOMBRAR, conOtraLinea(await definicion(db, NOMBRAR))],
    [VER, (await definicion(db, VER)).replace("select exists", "select  exists")],
  ] as const) {
    await sinDejarHuella(db, async () => {
      await db.exec(otra);
      await assert.rejects(aplicar(db, MIGRACION), new RegExp(`FRENO: ${firma.replaceAll(", ", ",").replace(/[().]/g, "\\$&")} no es la revisada`));
    });
  }
  assert.deepEqual(await foto(db), antes);
  await aplicar(db, MIGRACION);
});

test("solo cambian esas dos, se puede repetir, y el regreso las deja como estaban", async () => {
  const firmas = despues.filter((linea) => !antes.includes(linea)).map((linea) => linea.split(" | "));
  assert.deepEqual(firmas.map(([firma]) => firma), ["nombrar_moderador_comunidad(uuid,uuid)", "puedo_ver_publicacion(uuid)"]);
  for (const [firma, , , permisos] of firmas) assert.equal(antes.find((l) => l.startsWith(`${firma} | `))?.split(" | ")[3], permisos);
  assert.equal(antes.length, despues.length);
  await aplicar(db, MIGRACION);
  assert.deepEqual(await foto(db), despues);
  for (let vez = 0; vez < 2; vez++) {
    await revertir(db, REVERSION);
    assert.deepEqual(await foto(db), antes);
  }
  await aplicar(db, MIGRACION);
  assert.deepEqual(await foto(db), despues);
});
