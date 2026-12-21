/** Prueba de las RPC y permisos reales de guardadas, en PostgreSQL embebido. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  bloquear, comoUsuario, crearBaseConOrganizadores, darRol, esperaError, nuevaComunidad,
  nuevoMiembro, nuevoPerfil,
} from "./lib/pglite-comunidades";

let db: PGlite;
before(async () => {
  db = await crearBaseConOrganizadores();
  const sql = await readFile("supabase/migrations/20261220140000_comunidades_publicaciones_guardadas.sql", "utf8");
  await db.transaction(async (tx) => { await tx.exec(sql); });
});
after(async () => { await db?.close(); });

type Fila = {
  id: string; guardada: boolean; puedo_moderar: boolean; puedo_reaccionar: boolean; puedo_guardar: boolean;
  guardada_at: Date; [columna: string]: unknown;
};
function como<T>(u: string | null, sql: string, params: unknown[] = [], rol?: "anon" | "authenticated") {
  return comoUsuario(db, u, () => db.query<T>(sql, params), rol);
}
async function publicar(comunidad: string, autor: string, madre: string | null = null) {
  const { rows } = await db.query<{ id: string }>(
    "insert into public.community_posts(community_id,author_id,cuerpo,parent_post_id) values ($1,$2,'Aviso',$3) returning id",
    [comunidad, autor, madre]);
  return rows[0]!.id;
}
async function guardar(u: string | null, post: string | null, estado: boolean | null = true) {
  const { rows } = await como<{ r: { guardada: boolean } }>(
    u, "select public.establecer_publicacion_guardada($1,$2) as r", [post, estado]);
  return rows[0]!.r.guardada;
}
async function lista(u: string | null, time: Date | null = null, id: string | null = null, limite = 30) {
  return (await como<Fila>(u, "select * from public.publicaciones_guardadas($1,$2,$3)", [time,id,limite])).rows;
}
async function total(u: string | null) {
  return (await como<{ n: number }>(u, "select public.total_publicaciones_guardadas() as n")).rows[0]!.n;
}
const ids = (filas: Fila[]) => filas.map((f) => f.id);
const NO_DISPONIBLE = /^Esa publicacion ya no esta disponible\.$/;

test("la migracion fija el search_path y conserva los permisos de los feeds", async () => {
  for (const firma of [
    "public.feed_muro_comunidad(uuid,timestamptz,uuid,integer)",
    "public.feed_comunidades_explorar(timestamptz,uuid,integer)",
    "public.publicaciones_fijadas_de_comunidad(uuid)",
  ]) {
    const [funcion] = (await db.query<{ definer: boolean; config: string[] }>(
      "select prosecdef as definer, proconfig as config from pg_proc where oid=$1::regprocedure", [firma])).rows;
    assert.equal(funcion?.definer, true);
    assert.ok(funcion?.config.some(valor => /^search_path=(?:\"\")?$/.test(valor)));
    for (const rol of ["public", "anon", "authenticated"]) {
      const [permiso] = (await db.query<{ p: boolean }>(
        "select has_function_privilege($1,$2,'EXECUTE') as p", [rol, firma])).rows;
      assert.equal(permiso?.p, rol === "authenticated");
    }
  }
});

test("guardadas privadas, idempotencia, lectura y permisos en las tres tarjetas", async () => {
  const owner = await nuevoPerfil(db);
  const miembro = await nuevoPerfil(db);
  const ajeno = await nuevoPerfil(db);
  const comunidad = await nuevaComunidad(db, owner);
  await nuevoMiembro(db, comunidad, miembro);
  const post = await publicar(comunidad, owner);

  assert.equal(await guardar(miembro, post), true);
  const primeraGuardada = (await lista(miembro))[0]!.guardada_at;
  assert.equal(await guardar(miembro, post), true);
  assert.deepEqual((await lista(miembro))[0]!.guardada_at, primeraGuardada);
  assert.equal(await total(miembro), 1);
  assert.equal(await total(owner), 0);
  assert.deepEqual(await lista(owner), []);
  assert.deepEqual(ids(await lista(miembro)), [post]);
  assert.equal(await guardar(owner, post, false), false);
  assert.equal(await total(miembro), 1);

  await como(owner, "select public.fijar_publicacion_comunidad($1,true)", [post]);
  for (const [sql, params] of [
    ["select * from public.feed_muro_comunidad($1)", [comunidad]],
    ["select * from public.feed_comunidades_explorar()", []],
    ["select * from public.publicaciones_fijadas_de_comunidad($1)", [comunidad]],
  ] as const) {
    const [a] = (await como<Fila>(miembro, sql, [...params])).rows;
    const [b] = (await como<Fila>(owner, sql, [...params])).rows;
    assert.equal(a?.guardada, true);
    assert.equal(a?.puedo_reaccionar, true);
    assert.equal(a?.puedo_moderar, false);
    assert.equal(b?.guardada, false);
    assert.equal(b?.puedo_moderar, true);
  }

  // Una publica se puede guardar sin pertenecer, pero reaccionar ni moderar.
  assert.equal(await guardar(ajeno, post), true);
  const [publica] = await lista(ajeno);
  const forma = (await como<Fila>(ajeno, "select * from public.feed_muro_comunidad($1)", [comunidad])).rows[0]!;
  assert.deepEqual(Object.keys(publica!), [...Object.keys(forma), "guardada_at"]);
  assert.equal(publica?.puedo_reaccionar, false);
  assert.equal(publica?.puedo_guardar, true);
  assert.equal(publica?.puedo_moderar, false);
  await darRol(db, ajeno, "admin");
  assert.equal((await lista(ajeno))[0]?.puedo_moderar, true);

  assert.equal(await guardar(miembro, post, false), false);
  assert.equal(await guardar(miembro, post, false), false);
  assert.equal(await total(miembro), 0);
  assert.equal(await total(ajeno), 1);
});

test("el cursor se ordena por guardado y el total no depende de la pagina", async () => {
  const owner = await nuevoPerfil(db);
  const comunidad = await nuevaComunidad(db, owner);
  const posts = [await publicar(comunidad, owner), await publicar(comunidad, owner), await publicar(comunidad, owner)];
  for (const [i, post] of posts.entries()) {
    await guardar(owner, post);
    await db.query("update public.community_post_saves set created_at = now() - $1::interval where user_id=$2 and post_id=$3",
      [`${i} hours`, owner, post]);
  }
  const primera = await lista(owner, null, null, 2);
  assert.deepEqual(ids(primera), posts.slice(0, 2));
  const segunda = await lista(owner, primera[1]!.guardada_at, primera[1]!.id, 2);
  assert.deepEqual(ids(segunda), posts.slice(2));
  assert.equal(await total(owner), 3);
  await esperaError(lista(owner, null, posts[0]!), /se mandan juntos/, "22023");
});

test("visibilidad vigente: privacidad, salida, moderacion, bloqueos, veto, archivo y borrado", async () => {
  const owner = await nuevoPerfil(db);
  const miembro = await nuevoPerfil(db);
  const autor = await nuevoPerfil(db);
  const comunidad = await nuevaComunidad(db, owner, { privada: true });
  await nuevoMiembro(db, comunidad, miembro);
  await nuevoMiembro(db, comunidad, autor);
  const post = await publicar(comunidad, autor);
  const comentario = await publicar(comunidad, autor, post);
  const ajeno = await nuevoPerfil(db);
  await esperaError(guardar(ajeno, post), NO_DISPONIBLE, "P0002");
  await esperaError(guardar(miembro, comentario), NO_DISPONIBLE, "P0002");
  await guardar(miembro, post);

  const invisible = async () => {
    assert.deepEqual(await lista(miembro), []);
    assert.equal(await total(miembro), 0);
    await esperaError(guardar(miembro, post), NO_DISPONIBLE, "P0002");
  };
  await db.query("update public.community_posts set is_hidden=true where id=$1",[post]);
  await invisible();
  await db.query("update public.community_posts set is_hidden=false where id=$1",[post]);
  await db.query("update public.profiles set is_hidden=true where id=$1",[autor]);
  await invisible();
  await db.query("update public.profiles set is_hidden=false where id=$1",[autor]);
  await bloquear(db, autor, miembro);
  await invisible();
  await db.query("delete from public.user_blocks where blocker_id=$1 and blocked_id=$2",[autor,miembro]);
  await bloquear(db, miembro, autor);
  await invisible();
  await db.query("delete from public.user_blocks where blocker_id=$1 and blocked_id=$2",[miembro,autor]);
  await db.query("update public.communities set is_hidden=true where id=$1",[comunidad]);
  await invisible();
  await db.query("update public.communities set is_hidden=false where id=$1",[comunidad]);
  await db.query("update public.community_members set left_at=now() where community_id=$1 and user_id=$2",[comunidad,miembro]);
  await invisible();
  await db.query("update public.communities set es_privada=false where id=$1",[comunidad]);
  assert.equal(await total(miembro), 1);
  await como(owner, "select public.fijar_publicacion_comunidad($1,true)", [post]);
  const leerFijadas = async () => ids((await como<Fila>(miembro,
    "select * from public.publicaciones_fijadas_de_comunidad($1)", [comunidad])).rows);
  assert.deepEqual(await leerFijadas(), [post]);
  await bloquear(db, owner, miembro);
  await invisible();
  assert.deepEqual(await leerFijadas(), []);
  await db.query("delete from public.user_blocks where blocker_id=$1 and blocked_id=$2",[owner,miembro]);
  assert.deepEqual(await leerFijadas(), [post]);
  await db.query("insert into public.community_bans(community_id,user_id,vetado_por) values ($1,$2,$3)",[comunidad,miembro,owner]);
  await invisible();
  const vetado = (await como<Fila>(miembro, "select * from public.feed_muro_comunidad($1)", [comunidad])).rows[0]!;
  assert.equal(vetado.puedo_guardar, false);
  assert.equal(vetado.guardada, false);
  assert.equal(await guardar(miembro, post, false), false);
  await db.query("delete from public.community_bans where community_id=$1 and user_id=$2",[comunidad,miembro]);
  assert.equal(await total(miembro), 0);
  await guardar(miembro, post);
  await db.query("update public.communities set archived_at=now() where id=$1",[comunidad]);
  await invisible();
  await db.query("delete from public.community_posts where id=$1",[post]);
  assert.equal(await guardar(miembro, post, false), false);
  assert.equal((await db.query("select * from public.community_post_saves where post_id=$1",[post])).rows.length, 0);
});

test("sin sesion, suspendidos, entradas mal formadas, borrado de perfil y acceso directo", async () => {
  const u = await nuevoPerfil(db);
  const autor = await nuevoPerfil(db);
  const c = await nuevaComunidad(db, autor);
  const post = await publicar(c, autor);
  await esperaError(guardar(null,post), /Necesitas iniciar sesion/, "42501");
  await esperaError(guardar(u,null), /Faltan datos/, "22023");
  await esperaError(guardar(u,post,null), /Faltan datos/, "22023");
  await esperaError(guardar(u,randomUUID()), NO_DISPONIBLE, "P0002");
  assert.deepEqual(await lista(null), []);
  assert.equal(await total(null), 0);
  await como(autor, "select public.fijar_publicacion_comunidad($1,true)", [post]);
  for (const f of (await como<Fila>(null, "select * from public.publicaciones_fijadas_de_comunidad($1)", [c])).rows) {
    assert.equal(f.guardada, false);
    assert.equal(f.puedo_guardar, false);
    assert.equal(f.puedo_moderar, false);
    assert.equal(f.puedo_reaccionar, false);
  }
  await guardar(u,post);
  for (const sql of [
    "select * from public.community_post_saves",
    "delete from public.community_post_saves",
    "update public.community_post_saves set created_at=now()",
    "insert into public.community_post_saves(user_id,post_id) values ($1,$2)",
    "select vicino_guard.publicacion_guardable($1)",
    "select * from vicino_guard.metadatos_publicacion($2,$1)",
  ]) {
    const parametros = sql.includes("$2") ? [u,post] : sql.includes("$1") ? [post] : [];
    await esperaError(como(u,sql,parametros), /permission denied/, "42501");
  }
  for (const sql of [
    "select * from public.publicaciones_guardadas()",
    "select public.total_publicaciones_guardadas()",
    "select public.establecer_publicacion_guardada($1,true)",
  ]) {
    await esperaError(como(null,sql,sql.includes("$1") ? [post] : [],"anon"), /permission denied/, "42501");
  }
  const [rls] = (await db.query<{ relrowsecurity: boolean }>(
    "select relrowsecurity from pg_class where oid='public.community_post_saves'::regclass")).rows;
  assert.equal(rls?.relrowsecurity, true);
  for (const firma of [
    "public.establecer_publicacion_guardada(uuid,boolean)",
    "public.publicaciones_guardadas(timestamptz,uuid,integer)",
    "public.total_publicaciones_guardadas()",
  ]) {
    for (const rol of ["public", "anon", "authenticated"]) {
      const [permiso] = (await db.query<{ p: boolean }>("select has_function_privilege($1,$2,'EXECUTE') as p",[rol,firma])).rows;
      assert.equal(permiso?.p, rol === "authenticated");
    }
  }
  // PGlite tiene una sola conexion. La misma llave se toma antes de ambas ramas;
  // el orden y el PK hacen que save/unsave concurrentes sean estados serializados.
  const [def] = (await db.query<{ d: string }>(
    "select pg_get_functiondef('public.establecer_publicacion_guardada(uuid,boolean)'::regprocedure) as d")).rows;
  assert.match(def!.d, /pg_advisory_xact_lock[\s\S]*comunidad:guardar:[\s\S]*if not p_guardada/i);
  await db.query("update public.profiles set is_hidden=true where id=$1",[u]);
  const suspendido = (await como<Fila>(u, "select * from public.feed_muro_comunidad($1)", [c])).rows[0]!;
  assert.equal(suspendido.puedo_guardar, false);
  assert.equal(suspendido.guardada, false);
  assert.deepEqual(await lista(u), []);
  assert.equal(await total(u), 0);
  await esperaError(guardar(u,post), /Tu cuenta esta suspendida/, "42501");
  await db.query("delete from public.profiles where id=$1",[u]);
  assert.equal((await db.query("select * from public.community_post_saves where user_id=$1",[u])).rows.length, 0);
});
