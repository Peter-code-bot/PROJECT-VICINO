/**
 * Migracion de organizadores, seccion "Fijadas" (20261207100000): fijar y quitar publicaciones del muro y leerlas,
 * con las funciones REALES de comunidades cargadas en PGlite (scripts/lib/pglite-comunidades.ts). PGlite tiene una
 * sola conexion: la carrera entre dos que fijan se prueba exigiendo la llave comunidad:fijar:<comunidad> en el
 * texto de la funcion, no con dos sesiones (design.md D4).
 *
 * Correr: pnpm exec tsx --test scripts/test-comunidades-fijadas-sql.ts
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { bloquear, comoUsuario, crearBaseConOrganizadores, esperaError, nuevaComunidad, nuevoMiembro,
  nuevoPerfil } from "./lib/pglite-comunidades";

interface Fijada { fijada: boolean }
interface FilaFijada { id: string; author_nombre: string; fijada_at: Date; [columna: string]: unknown }

// Mensajes exactos de la base (plan, "Mensajes de la base").
const SIN_SESION = /^Necesitas iniciar sesion\.$/;
const FALTAN_DATOS = /^Faltan datos\.$/;
const SUSPENDIDA = /^Tu cuenta esta suspendida\.$/;
const COMUNIDAD_NO_DISPONIBLE = /^Esa comunidad no esta disponible\.$/;
const POST_NO_DISPONIBLE = /^Esa publicacion ya no esta disponible\.$/;
const SOLO_MANDO = /^Solo quien administra la comunidad puede hacer esto\.$/;
const SOLO_RAIZ = /^Solo se pueden fijar publicaciones, no comentarios\.$/;
const TOPE = /^Ya hay 3 publicaciones fijadas\. Quita una para fijar otra\.$/;

const FIJAR_FIRMA = "public.fijar_publicacion_comunidad(uuid, boolean)";
const LEER_FIRMA = "public.publicaciones_fijadas_de_comunidad(uuid)";
const MURO_FIRMA = "public.feed_muro_comunidad(uuid, timestamptz, uuid, integer)";

let db: PGlite;
before(async () => { db = await crearBaseConOrganizadores(); });
after(async () => { await db?.close(); });

// --- Ayudantes de esta prueba ------------------------------------------------

/** La unica fila de un resultado. */
function sola<T>(rows: T[]): T {
  assert.equal(rows.length, 1, "se esperaba exactamente una fila");
  return rows[0] as T;
}
const fila = async <T>(sql: string, params: unknown[] = []): Promise<T> => sola((await db.query<T>(sql, params)).rows);
const numero = async (sql: string, params: unknown[]): Promise<number> => (await fila<{ n: number }>(sql, params)).n;

/** Una consulta como esa persona: authenticated, o el rol que se pida. */
const como = <T>(userId: string | null, sql: string, params: unknown[], rol?: Parameters<typeof comoUsuario>[3]) =>
  comoUsuario(db, userId, () => db.query<T>(sql, params), rol);

const pedirFijar = (u: string | null, post: string | null, fijar: boolean | null) =>
  como<{ r: Fijada }>(u, "select public.fijar_publicacion_comunidad($1, $2) as r", [post, fijar]);
const fijar = async (u: string, post: string, si = true): Promise<boolean> =>
  sola((await pedirFijar(u, post, si)).rows).r.fijada;
const leer = async (u: string | null, comunidad: string | null): Promise<FilaFijada[]> =>
  (await como<FilaFijada>(u, "select * from public.publicaciones_fijadas_de_comunidad($1)", [comunidad])).rows;

/** Una publicacion de muro de `autor`, con `edad` desde ahora hacia atras. */
async function publicar(comunidad: string, autor: string, edad = "0 seconds"): Promise<string> {
  return (await fila<{ id: string }>(
    `insert into public.community_posts (community_id, author_id, cuerpo, created_at)
     values ($1, $2, 'Aviso del barrio', now() - $3::interval) returning id`,
    [comunidad, autor, edad])).id;
}
const comentar = async (comunidad: string, autor: string, madre: string): Promise<string> =>
  (await fila<{ id: string }>(
    `insert into public.community_posts (community_id, author_id, parent_post_id, cuerpo)
     values ($1, $2, $3, 'Un comentario') returning id`, [comunidad, autor, madre])).id;
const ocultar = (post: string, oculto: boolean) =>
  db.query("update public.community_posts set is_hidden = $2 where id = $1", [post, oculto]);
const pines = (comunidad: string) =>
  numero("select count(*)::int as n from public.community_post_pins where community_id = $1", [comunidad]);
/** Escalonar los instantes de fijado: el primero el mas viejo. */
const fecharPin = (post: string, hace: string) =>
  db.query("update public.community_post_pins set created_at = now() - $2::interval where post_id = $1", [post, hace]);

/** Una comunidad con dueno, moderador y un miembro. */
async function comunidadConMando(o: { privada?: boolean } = {}) {
  const owner = await nuevoPerfil(db);
  const moderador = await nuevoPerfil(db);
  const miembro = await nuevoPerfil(db);
  const comunidad = await nuevaComunidad(db, owner, o);
  await nuevoMiembro(db, comunidad, moderador, "moderator");
  await nuevoMiembro(db, comunidad, miembro);
  return { owner, moderador, miembro, comunidad };
}

// --- Pruebas del plan (Tarea 6, paso 1) ---------------------------------------

test("cuarta fijada", async () => {
  const { owner, moderador, miembro, comunidad } = await comunidadConMando();
  const posts = [await publicar(comunidad, miembro), await publicar(comunidad, miembro),
    await publicar(comunidad, miembro), await publicar(comunidad, miembro)];
  const [a, b, c, d] = posts as [string, string, string, string];

  assert.equal(await fijar(owner, a), true);
  assert.equal(await fijar(moderador, b), true);
  assert.equal(await fijar(owner, c), true);
  // La cuarta no cabe; el mensaje trae el tope (comunidades_limite('fijadas')).
  await esperaError(pedirFijar(owner, d, true), TOPE, "23514");
  assert.equal(await pines(comunidad), 3);

  // Quitar una libera el lugar.
  assert.equal(await fijar(owner, a, false), false);
  assert.equal(await fijar(moderador, d), true);

  // Un comentario no se fija, ni el que la lectura nunca devolveria.
  const comentario = await comentar(comunidad, miembro, b);
  await esperaError(pedirFijar(owner, comentario, true), SOLO_RAIZ, "22023");
  // Un miembro raso no fija ni quita.
  await esperaError(pedirFijar(miembro, a, true), SOLO_MANDO, "42501");
  await esperaError(pedirFijar(miembro, b, false), SOLO_MANDO, "42501");
  assert.equal(await pines(comunidad), 3);
});

test("fijar o quitar dos veces no falla y no duplica", async () => {
  const { owner, moderador, miembro, comunidad } = await comunidadConMando();
  const post = await publicar(comunidad, miembro);
  assert.equal(await fijar(owner, post), true);
  assert.equal(await fijar(moderador, post), true);
  assert.equal(await pines(comunidad), 1);
  // Con el tope lleno, repetir la que ya esta fijada no choca con el tope.
  const otras = [await publicar(comunidad, miembro), await publicar(comunidad, miembro)];
  for (const o of otras) await fijar(owner, o);
  assert.equal(await pines(comunidad), 3);
  assert.equal(await fijar(owner, post), true);
  assert.equal(await fijar(owner, post, false), false);
  assert.equal(await fijar(owner, post, false), false);
  assert.equal(await pines(comunidad), 2);
  // Quien fijo se guarda en la tabla (nunca se lee por RPC).
  const [otra] = otras as [string, string];
  assert.equal((await fila<{ fijada_por: string }>(
    "select fijada_por from public.community_post_pins where post_id = $1", [otra])).fijada_por, owner);
});

test("una oculta deja de contar y una borrada se va", async () => {
  const { owner, miembro, comunidad } = await comunidadConMando();
  const [a, b, c, d, e] = [await publicar(comunidad, miembro), await publicar(comunidad, miembro),
    await publicar(comunidad, miembro), await publicar(comunidad, miembro), await publicar(comunidad, miembro)] as
    [string, string, string, string, string];
  await fijar(owner, a); await fijar(owner, b); await fijar(owner, c);
  await fecharPin(a, "3 hours"); await fecharPin(b, "2 hours"); await fecharPin(c, "1 hour");

  // Moderacion oculta una fijada: ya no cuenta para el tope y la lectura no la trae.
  await ocultar(a, true);
  assert.deepEqual((await leer(miembro, comunidad)).map((f) => f.id), [c, b]);
  assert.equal(await fijar(owner, d), true);
  await esperaError(pedirFijar(owner, e, true), TOPE, "23514");

  // Quitar una oculta siempre se puede (la fila no se queda atorada); fijar una oculta no.
  assert.equal(await fijar(owner, a, false), false);
  assert.equal(await pines(comunidad), 3);
  await esperaError(pedirFijar(owner, a, true), POST_NO_DISPONIBLE, "P0002");

  // Una borrada se va con su fila de fijada y libera el lugar.
  await db.query("delete from public.community_posts where id = $1", [b]);
  assert.equal(await numero("select count(*)::int as n from public.community_post_pins where post_id = $1", [b]), 0);
  assert.equal(await pines(comunidad), 2);
  assert.equal(await fijar(owner, e), true);
  // Una publicacion que ya no existe: fijar y quitar dan lo mismo.
  await esperaError(pedirFijar(owner, b, true), POST_NO_DISPONIBLE, "P0002");
  await esperaError(pedirFijar(owner, b, false), POST_NO_DISPONIBLE, "P0002");
});

test("la lectura se topa en 3 aunque la moderacion restaure una oculta", async () => {
  const { owner, miembro, comunidad } = await comunidadConMando();
  const [a, b, c, d] = [await publicar(comunidad, miembro), await publicar(comunidad, miembro),
    await publicar(comunidad, miembro), await publicar(comunidad, miembro)] as [string, string, string, string];
  await fijar(owner, a); await fecharPin(a, "4 hours");
  await ocultar(a, true);
  await fijar(owner, b); await fijar(owner, c); await fijar(owner, d);
  await fecharPin(b, "3 hours"); await fecharPin(c, "2 hours"); await fecharPin(d, "1 hour");
  await ocultar(a, false);
  assert.equal(await pines(comunidad), 4);
  // Las 3 mas nuevas por fijada_at, de la mas nueva a la mas vieja; la restaurada (la mas vieja) queda fuera.
  assert.deepEqual((await leer(miembro, comunidad)).map((f) => f.id), [d, c, b]);
});

test("mismas columnas que el muro mas fijada_at, sin quien fijo", async () => {
  const resultado = async (firma: string) =>
    (await fila<{ r: string }>("select pg_get_function_result($1::regprocedure) as r", [firma])).r;
  const muro = await resultado(MURO_FIRMA);
  const fijadas = await resultado(LEER_FIRMA);
  assert.equal(fijadas, muro.replace(/\)$/, ", fijada_at timestamp with time zone)"));
  assert.ok(!/fijada_por/.test(fijadas), "la lectura no puede devolver quien fijo");
  assert.match(fijadas, /^TABLE\(id uuid, community_id uuid, community_nombre text, community_es_privada boolean, /);

  // Una fila real: las claves son las del muro mas fijada_at, y el nombre es el visible.
  const { owner, miembro, comunidad } = await comunidadConMando();
  await db.query(
    `update public.profiles set es_vendedor = true, seller_type = 'business', nombre_negocio = 'Tienda Lupita'
      where id = $1`, [miembro]);
  const post = await publicar(comunidad, miembro);
  await fijar(owner, post);
  const [fila1] = await leer(owner, comunidad);
  assert.ok(fila1);
  const muroFila = sola((await como<Record<string, unknown>>(owner,
    "select * from public.feed_muro_comunidad($1)", [comunidad])).rows.filter((f) => f.id === post));
  assert.deepEqual(Object.keys(fila1), [...Object.keys(muroFila), "fijada_at"]);
  assert.equal(fila1.author_nombre, "Tienda Lupita");
  assert.ok(fila1.fijada_at instanceof Date);
});

test("quien tiene bloqueo con el autor no ve esa fijada", async () => {
  const { owner, moderador, miembro, comunidad } = await comunidadConMando();
  const autor = await nuevoPerfil(db);
  const suspendido = await nuevoPerfil(db);
  for (const u of [autor, suspendido]) await nuevoMiembro(db, comunidad, u);
  const delAutor = await publicar(comunidad, autor);
  const delSuspendido = await publicar(comunidad, suspendido);
  const normal = await publicar(comunidad, moderador);
  for (const p of [delAutor, delSuspendido, normal]) await fijar(owner, p);

  // Sin bloqueos, el miembro ve las tres; la cuenta suspendida deja de verse.
  assert.equal((await leer(miembro, comunidad)).length, 3);
  await db.query("update public.profiles set is_hidden = true where id = $1", [suspendido]);
  assert.deepEqual((await leer(miembro, comunidad)).map((f) => f.id).sort(), [delAutor, normal].sort());

  // El bloqueo en cualquier sentido esconde la fijada de ese autor; los demas siguen viendola.
  await bloquear(db, miembro, autor);
  assert.deepEqual((await leer(miembro, comunidad)).map((f) => f.id), [normal]);
  assert.equal((await leer(owner, comunidad)).length, 2);
  await db.query("delete from public.user_blocks");
  await bloquear(db, autor, miembro);
  assert.deepEqual((await leer(miembro, comunidad)).map((f) => f.id), [normal]);
});

test("las fijadas de una privada o de una comunidad caida no salen a quien no puede verlas", async () => {
  const { owner, miembro, comunidad } = await comunidadConMando({ privada: true });
  const ajeno = await nuevoPerfil(db);
  const post = await publicar(comunidad, miembro);
  await fijar(owner, post);
  assert.equal((await leer(miembro, comunidad)).length, 1);
  assert.deepEqual(await leer(ajeno, comunidad), []);

  // Una publica oculta o archivada: nadie la lee; el mando todavia puede quitar la fijada.
  const publica = await comunidadConMando();
  const p2 = await publicar(publica.comunidad, publica.miembro);
  await fijar(publica.owner, p2);
  assert.equal((await leer(ajeno, publica.comunidad)).length, 1);
  await db.query("update public.communities set archived_at = now() where id = $1", [publica.comunidad]);
  assert.deepEqual(await leer(ajeno, publica.comunidad), []);
  assert.deepEqual(await leer(publica.miembro, publica.comunidad), []);
  assert.equal(await fijar(publica.owner, p2, false), false);
  // Pero ya no se fija en una comunidad que no esta viva.
  const p3 = await publicar(publica.comunidad, publica.miembro);
  await esperaError(pedirFijar(publica.owner, p3, true), COMUNIDAD_NO_DISPONIBLE, "P0002");
});

test("el mando es el de la comunidad de la publicacion; sesion, suspension y datos", async () => {
  const a = await comunidadConMando();
  const b = await comunidadConMando();
  const post = await publicar(a.comunidad, a.miembro);
  // Mando de otra comunidad: no puede.
  await esperaError(pedirFijar(b.owner, post, true), SOLO_MANDO, "42501");
  await esperaError(pedirFijar(null, post, true), SIN_SESION, "42501");
  await esperaError(pedirFijar(a.owner, null, true), FALTAN_DATOS, "22023");
  await esperaError(pedirFijar(a.owner, post, null), FALTAN_DATOS, "22023");
  await esperaError(pedirFijar(a.owner, "00000000-0000-4000-8000-000000000001", true), POST_NO_DISPONIBLE, "P0002");
  // Quien dejo la comunidad ya no manda.
  await db.query("update public.community_members set left_at = now() where user_id = $1 and community_id = $2",
    [a.moderador, a.comunidad]);
  await esperaError(pedirFijar(a.moderador, post, true), SOLO_MANDO, "42501");
  // Suspendido: nada.
  await db.query("update public.profiles set is_hidden = true where id = $1", [a.owner]);
  await esperaError(pedirFijar(a.owner, post, true), SUSPENDIDA, "42501");
  assert.equal(await pines(a.comunidad), 0);
});

test("permisos y llave: solo authenticated, y la llave de fijar y no la de mando", async () => {
  const puede = async (rol: string, funcion: string) =>
    (await fila<{ p: boolean }>("select has_function_privilege($1, $2, 'EXECUTE') as p", [rol, funcion])).p;
  for (const funcion of [FIJAR_FIRMA, LEER_FIRMA]) {
    assert.equal(await puede("authenticated", funcion), true, `authenticated no ejecuta ${funcion}`);
    assert.equal(await puede("anon", funcion), false, `anon ejecuta ${funcion}`);
    assert.equal(await puede("public", funcion), false, `public ejecuta ${funcion}`);
  }
  const { owner, miembro, comunidad } = await comunidadConMando();
  const post = await publicar(comunidad, miembro);
  await esperaError(como(null, "select public.fijar_publicacion_comunidad($1, true)", [post], "anon"),
    /permission denied/, "42501");
  await esperaError(como(null, "select * from public.publicaciones_fijadas_de_comunidad($1)", [comunidad], "anon"),
    /permission denied/, "42501");
  // La tabla de fijadas sigue sin grants para el cliente, aunque haya filas.
  await fijar(owner, post);
  await esperaError(como(miembro, "select * from public.community_post_pins", []), /permission denied/, "42501");

  const def = (await fila<{ d: string }>("select pg_get_functiondef($1::regprocedure) as d", [FIJAR_FIRMA])).d;
  assert.match(def, /pg_advisory_xact_lock/);
  assert.match(def, /hashtextextended\('comunidad:fijar:'/);
  assert.ok(!/comunidad:mando/.test(def), "fijar no toma la llave de mando");
  assert.ok(!/for update|for no key update/i.test(def), "fijar no bloquea filas de evento ni de communities");
  assert.match(def, /SECURITY DEFINER/);
});
