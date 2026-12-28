/**
 * Entrar o salir de una comunidad y dar o quitar «Me gusta» mandando cómo tiene que quedar (20261231003500), con las
 * funciones REALES de comunidades cargadas en PGlite (scripts/lib/pglite-comunidades.ts). PGlite tiene una sola conexión:
 * que las dos esperan la misma llave que las que alternan se mira en pg_locks.
 *
 * Correr: pnpm exec tsx --test scripts/test-comunidades-como-tiene-que-quedar-sql.ts
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { comoUsuario, crearBaseConOrganizadores, esperaError, extraerFuncionTalCual, nuevaComunidad, nuevoMiembro,
  nuevoPerfil } from "./lib/pglite-comunidades";
import { aplicar, bloque, conOtraLinea, definicion, foto, revertir, sinDejarHuella, sola } from "./lib/probar-migracion";

const MIGRACION = "supabase/migrations/20261231003500_comunidades_como_tiene_que_quedar.sql";
const REVERSION = "docs/rollback/20261231003500_comunidades_como_tiene_que_quedar_rollback.sql";
/** Donde está la vigente de alternar_like_publicacion, que el arnés no carga. */
const FUENTE_DEL_LIKE = "supabase/migrations/20260912230000_comunidades_visibilidad_solicitudes_moderadores_centro.sql";
const MEMBRESIA = "public.establecer_membresia_comunidad(uuid,boolean)";
const LIKE = "public.establecer_like_publicacion(uuid,boolean)";

interface Membresia { soy_miembro: boolean; miembros_count: number; archivada: boolean }
interface Like { le_di_like: boolean; likes_count: number }

let db: PGlite;
let antes: string[];
before(async () => {
  db = await crearBaseConOrganizadores();
  const alternarLike = extraerFuncionTalCual(await readFile(FUENTE_DEL_LIKE, "utf8"), "public.alternar_like_publicacion");
  assert.ok(alternarLike);
  await db.exec(`${alternarLike}
    revoke all on function public.alternar_like_publicacion(uuid) from public, anon, authenticated;
    grant execute on function public.alternar_like_publicacion(uuid) to authenticated;`);
  antes = await foto(db);
  await aplicar(db, MIGRACION);
});
after(async () => { await db?.close(); });

const como = async <T>(u: string | null, sql: string, params: unknown[], rol?: "anon"): Promise<T> =>
  sola((await comoUsuario(db, u, () => db.query<{ r: T }>(`select ${sql} as r`, params), rol)).rows).r;
const membresia = (u: string | null, comunidad: string | null, dentro: boolean | null, rol?: "anon") =>
  como<Membresia>(u, "public.establecer_membresia_comunidad($1, $2)", [comunidad, dentro], rol);
const like = (u: string | null, post: string | null, quiere: boolean | null, rol?: "anon") =>
  como<Like>(u, "public.establecer_like_publicacion($1, $2)", [post, quiere], rol);
const publicar = async (u: string, comunidad: string): Promise<string> => {
  const id = randomUUID();
  await db.query("insert into public.community_posts (id, community_id, author_id, cuerpo) values ($1, $2, $3, 'Hola')", [id, comunidad, u]);
  return id;
};
const cuantas = async (sql: string, params: unknown[]): Promise<number> =>
  sola((await db.query<{ n: number }>(sql, params)).rows).n;

test("entrar y salir dejan como se pidió, y repetirlo no cambia nada", async () => {
  const [duena, ana] = [await nuevoPerfil(db), await nuevoPerfil(db)];
  const comunidad = await nuevaComunidad(db, duena);
  assert.deepEqual(await membresia(ana, comunidad, false), { soy_miembro: false, miembros_count: 1, archivada: false });
  for (let vuelta = 0; vuelta < 3; vuelta += 1) {
    assert.deepEqual(await membresia(ana, comunidad, true), { soy_miembro: true, miembros_count: 2, archivada: false });
  }
  for (let vuelta = 0; vuelta < 3; vuelta += 1) {
    assert.deepEqual(await membresia(ana, comunidad, false), { soy_miembro: false, miembros_count: 1, archivada: false });
  }
});

test("«Me gusta» queda como se pidió, y repetirlo no cambia nada ni gasta cuota", async () => {
  const [duena, ana] = [await nuevoPerfil(db), await nuevoPerfil(db)];
  const comunidad = await nuevaComunidad(db, duena);
  await nuevoMiembro(db, comunidad, ana);
  const post = await publicar(duena, comunidad);
  assert.deepEqual(await like(ana, post, false), { le_di_like: false, likes_count: 0 });
  for (let vuelta = 0; vuelta < 3; vuelta += 1) assert.deepEqual(await like(ana, post, true), { le_di_like: true, likes_count: 1 });
  assert.equal(await cuantas("select count(*)::int as n from public.community_post_quota where user_id = $1 and tipo = 'reaccion'", [ana]), 1);
  // El de otra persona no cuenta como mío.
  assert.deepEqual(await like(duena, post, false), { le_di_like: false, likes_count: 1 });
  for (let vuelta = 0; vuelta < 3; vuelta += 1) assert.deepEqual(await like(ana, post, false), { le_di_like: false, likes_count: 0 });
});

test("las reglas de siempre: privada, ajena, oculta, y la última persona que sale", async () => {
  const [duena, ana] = [await nuevoPerfil(db), await nuevoPerfil(db)];
  const privada = await nuevaComunidad(db, duena, { privada: true });
  const suya = await publicar(duena, privada);
  await esperaError(membresia(ana, privada, true), /es privada: solicita unirte/, "42501");
  await esperaError(like(ana, suya, true), /No puedes reaccionar a esa publicacion/, "42501");
  await esperaError(like(ana, suya, false), /No puedes reaccionar a esa publicacion/, "42501");

  const publica = await nuevaComunidad(db, duena);
  await esperaError(like(ana, await publicar(duena, publica), true), /Unete a la comunidad para reaccionar/, "42501");

  // De una oculta se sale igual, y quien no está dentro no se entera ni de cuánta gente tiene.
  const oculta = await nuevaComunidad(db, duena, { oculta: true });
  await esperaError(membresia(ana, oculta, true), /no esta disponible/, "P0002");
  assert.deepEqual(await membresia(ana, oculta, false), { soy_miembro: false, miembros_count: 0, archivada: false });
  await nuevoMiembro(db, oculta, ana);
  assert.equal((await membresia(ana, oculta, false)).soy_miembro, false);

  const sola_ = await nuevoPerfil(db);
  const ultima = await nuevaComunidad(db, sola_);
  assert.deepEqual(await membresia(sola_, ultima, false), { soy_miembro: false, miembros_count: 0, archivada: true });
  assert.equal((await membresia(sola_, ultima, false)).soy_miembro, false);
});

test("sin sesión o sin datos, no", async () => {
  const ana = await nuevoPerfil(db);
  const id = randomUUID();
  await esperaError(membresia(null, id, true), /Necesitas iniciar sesion/, "42501");
  await esperaError(like(null, id, true), /Necesitas iniciar sesion/, "42501");
  await esperaError(membresia(null, id, true, "anon"), /permission denied/, "42501");
  await esperaError(like(null, id, true, "anon"), /permission denied/, "42501");
  for (const [uno, dos] of [[null, true], [id, null]] as const) {
    await esperaError(membresia(ana, uno, dos), /Faltan datos/, "22023");
    await esperaError(like(ana, uno, dos), /Faltan datos/, "22023");
  }
});

test("miran cómo está con la misma llave que toman las que alternan", async () => {
  const [duena, ana] = [await nuevoPerfil(db), await nuevoPerfil(db)];
  const comunidad = await nuevaComunidad(db, duena);
  await nuevoMiembro(db, comunidad, ana);
  const post = await publicar(duena, comunidad);
  for (const [llave, pedir] of [
    ["comunidad:membresia:", () => membresia(ana, comunidad, true)],
    ["comunidad:like:", () => like(ana, post, false)],
  ] as const) {
    await sinDejarHuella(db, async () => {
      await pedir();
      assert.equal(await cuantas(
        `select count(*)::int as n from pg_locks l, (select hashtextextended($1, 0) as k) h
          where l.locktype = 'advisory' and l.granted
            and ((l.classid::bigint << 32) | l.objid::bigint) = h.k`, [llave + ana]), 1, llave);
    });
  }
});

test("solo se agregan las dos; se aplica dos veces y se revierte dos veces", async () => {
  const con = await foto(db);
  const nuevas = con.filter((f) => !antes.includes(f)).map((f) => f.split(" | ")[0]);
  assert.deepEqual(nuevas, ["establecer_like_publicacion(uuid,boolean)", "establecer_membresia_comunidad(uuid,boolean)"]);
  await aplicar(db, MIGRACION);
  assert.deepEqual(await foto(db), con);
  await db.exec("create schema if not exists supabase_migrations; create table if not exists supabase_migrations.schema_migrations (version text primary key)");
  await db.query("insert into supabase_migrations.schema_migrations values ('20261231003500'), ('20261231003400') on conflict do nothing");
  await revertir(db, REVERSION);
  await revertir(db, REVERSION);
  assert.deepEqual(await foto(db), antes);
  assert.deepEqual((await db.query("select version from supabase_migrations.schema_migrations")).rows, [{ version: "20261231003400" }]);
  await aplicar(db, MIGRACION);
  assert.deepEqual(await foto(db), con);
});

test("el freno para si alguna es otra, y la migración no lleva palabras que borran", async () => {
  const freno = await bloque(MIGRACION, "freno");
  for (const firma of ["public.alternar_membresia_comunidad(uuid)", "public.alternar_like_publicacion(uuid)", MEMBRESIA, LIKE]) {
    await sinDejarHuella(db, async () => {
      await db.exec(conOtraLinea(await definicion(db, firma)));
      await esperaError(db.exec(freno), /FRENO: .* no es la conocida/);
    });
  }
  assert.doesNotMatch(await readFile(MIGRACION, "utf8"), /delete|drop|truncate/i);
});
