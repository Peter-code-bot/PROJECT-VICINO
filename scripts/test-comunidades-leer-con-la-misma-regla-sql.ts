/**
 * Leer publicaciones, fotos y videos de comunidades sigue la regla de puedo_ver_publicacion (20261231005100), con las funciones y las
 * reglas REALES cargadas en PGlite (scripts/lib/pglite-comunidades.ts).
 *
 * Correr: pnpm exec tsx --test scripts/test-comunidades-leer-con-la-misma-regla-sql.ts
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { bloquear, comoUsuario, crearBaseConOrganizadores, darRol, extraerFuncion, nuevaComunidad, nuevoMiembro,
  nuevoPerfil } from "./lib/pglite-comunidades";
import { nuevaPublicacion } from "./lib/pglite-moderacion";
import { aplicar, comentar, definicion, foto, revertir, sinDejarHuella, sola } from "./lib/probar-migracion";

const NOMBRE = "20261231005100_comunidades_leer_con_la_misma_regla";
const MIGRACION = `supabase/migrations/${NOMBRE}.sql`;
const REVERSION = `docs/rollback/${NOMBRE}_rollback.sql`;
const PUBLICAS = "public.comunidades_publicas_ids()";

let db: PGlite;
let antes: string[];
let despues: string[];
before(async () => {
  db = await crearBaseConOrganizadores();
  await db.exec("create schema supabase_migrations; create table supabase_migrations.schema_migrations (version text primary key)");
  await aplicar(db, "supabase/migrations/20261231002200_comunidades_ver_y_nombrar.sql");
  await comentar(db, PUBLICAS, "supabase/migrations/20260912230000_comunidades_visibilidad_solicitudes_moderadores_centro.sql");
  // Con la que la regla de community-media decide: sale de su migracion.
  const fotoALaVista = extraerFuncion(await readFile("supabase/migrations/20261223230000_fotos_de_comunidades.sql", "utf8"),
    "vicino_guard.foto_de_comunidad_a_la_vista");
  assert.ok(fotoALaVista);
  await db.exec(`${fotoALaVista} grant execute on function vicino_guard.foto_de_comunidad_a_la_vista(text) to authenticated`);
  antes = await foto(db);
  await aplicar(db, MIGRACION);
  despues = await foto(db);
});
after(async () => { await db?.close(); });

const personas = async (n: number) => Promise.all(Array.from({ length: n }, () => nuevoPerfil(db)));
const como = <T>(u: string, sql: string, params: unknown[] = []) => comoUsuario(db, u, async () => (await db.query<T>(sql, params)).rows);
/** Lo que se lee de la tabla, lo que dice la regla y si se abre su foto. Los tres tienen que decir lo mismo. */
async function ve(u: string, post: string): Promise<boolean> {
  const { rows } = await db.query<{ imagen: string }>("select imagenes[1] as imagen from public.community_posts where id = $1", [post]);
  const lee = (await como(u, "select cuerpo, imagenes from public.community_posts where id = $1", [post])).length === 1;
  const { regla, imagen } = sola(await como<{ regla: boolean; imagen: boolean }>(u,
    "select public.puedo_ver_publicacion($1) as regla, vicino_guard.foto_de_comunidad_a_la_vista($2) as imagen", [post, sola(rows).imagen]));
  assert.deepEqual([lee, imagen], [regla, regla]);
  return lee;
}
async function conFoto(comunidad: string, autor: string): Promise<string> {
  const post = await nuevaPublicacion(db, comunidad, autor);
  await db.query("update public.community_posts set imagenes = array[$2] where id = $1", [post, `${comunidad}/${autor}/${post}.webp`]);
  return post;
}

test("lo que se lee de una publicación, con su foto, es lo que dice puedo_ver_publicacion", async () => {
  const [duena, autora, visita, bloqueada, bloqueadora] = await personas(5) as [string, string, string, string, string];
  await bloquear(db, duena, bloqueada);
  await bloquear(db, bloqueadora, duena);
  for (const privada of [false, true]) {
    const comunidad = await nuevaComunidad(db, duena, { privada });
    await nuevoMiembro(db, comunidad, autora);
    const post = await conFoto(comunidad, autora);
    for (const [quien, puede] of [[visita, !privada], [bloqueada, false], [bloqueadora, false], [autora, true], [duena, true]] as const) {
      assert.equal(await ve(quien, post), puede);
    }
  }
});

test("a los miembros no les cambia, ni en una comunidad sin nadie al mando; el equipo sigue leyendo", async () => {
  const [duena, autora, miembro, visita, moderador, vetada] = await personas(6) as [string, string, string, string, string, string];
  const comunidad = await nuevaComunidad(db, duena);
  for (const u of [autora, miembro]) await nuevoMiembro(db, comunidad, u);
  const post = await conFoto(comunidad, autora);
  await bloquear(db, duena, miembro);
  await nuevoMiembro(db, comunidad, miembro);
  assert.equal(await ve(miembro, post), true);
  await bloquear(db, autora, vetada);
  assert.equal(await ve(vetada, post), false);
  await darRol(db, moderador, "moderator");
  await bloquear(db, duena, moderador);
  assert.equal((await como(moderador, "select 1 from public.community_posts where id = $1", [post])).length, 1);
  await sinDejarHuella(db, async () => {
    await db.query("update public.communities set owner_id = null where id = $1", [comunidad]);
    for (const u of [visita, moderador]) assert.equal(await ve(u, post), true);
  });
});

test("en una página, las comunidades se resuelven una vez por consulta y no una por fila", async () => {
  const [duena, visita, bloqueada] = await personas(3) as [string, string, string];
  await bloquear(db, duena, bloqueada);
  await sinDejarHuella(db, async () => {
    const comunidad = await nuevaComunidad(db, duena);
    // Cuatrocientas publicaciones, sin los topes de quien publica.
    await db.exec("set local session_replication_role = replica");
    await db.query(`insert into public.community_posts (community_id, author_id, cuerpo, created_at)
      select $1, $2, 'Aviso ' || n, now() - n * interval '1 minute' from generate_series(1, 400) n`, [comunidad, duena]);
    await db.exec("set local session_replication_role = origin");
    const pagina = `select id, cuerpo from public.community_posts where community_id = '${comunidad}' order by created_at desc, id desc limit 30`;
    for (const [quien, filas] of [[visita, 30], [bloqueada, 0]] as const) {
      assert.equal((await como(quien, pagina)).length, filas);
      const plan = (await como<{ "QUERY PLAN": string }>(quien, `explain (analyze, costs off, timing off) ${pagina}`)).map((f) => f["QUERY PLAN"]);
      const conjuntos = plan.filter((linea) => /ProjectSet/.test(linea));
      assert.ok(conjuntos.length >= 1, plan.join("\n"));
      for (const linea of conjuntos) assert.match(linea, /loops=1\)|never executed/, plan.join("\n"));
    }
  });
});

test("solo cambia esa función; sobre una versión que no conoce se detiene sin cambiar nada", async () => {
  const cambian = despues.filter((linea) => !antes.includes(linea)).map((linea) => linea.split(" | "));
  assert.deepEqual(cambian.map(([firma]) => firma), ["comunidades_publicas_ids()"]);
  assert.equal(antes.find((l) => l.startsWith("comunidades_publicas_ids() | "))?.split(" | ")[3], cambian[0]?.[3]);
  assert.equal(antes.length, despues.length);
  await sinDejarHuella(db, async () => {
    await db.exec((await definicion(db, PUBLICAS)).replace("select c.id", "select  c.id"));
    await assert.rejects(aplicar(db, MIGRACION), /FRENO: public\.comunidades_publicas_ids\(\) no es la revisada/);
  });
});

test("se puede repetir, y el regreso la deja como estaba", async () => {
  await aplicar(db, MIGRACION);
  assert.deepEqual(await foto(db), despues);
  for (let vez = 0; vez < 2; vez++) {
    await revertir(db, REVERSION);
    assert.deepEqual(await foto(db), antes);
  }
  await aplicar(db, MIGRACION);
  assert.deepEqual(await foto(db), despues);
});
