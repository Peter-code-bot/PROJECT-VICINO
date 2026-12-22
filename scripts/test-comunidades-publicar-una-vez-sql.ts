/**
 * Migracion "publicar una sola vez" (20261223180000), con las funciones REALES de comunidades cargadas en PGlite
 * (scripts/lib/pglite-comunidades.ts): publicar_en_comunidad gana p_clave, la clave de un envio.
 * - Repetir un envio con su clave devuelve la publicacion (o el comentario) que ya se guardo: sin otra fila, sin otro
 *   aviso y sin gastar cuota. La clave se anota en el libro de la cuota, y el id nunca sale de ella.
 * - Lo que ya se elimino no cuenta: repetirlo es publicar otra.
 * - Sin clave, como llaman las paginas de antes, todo sigue igual.
 * PGlite tiene una sola conexion: dos envios a la vez con la misma clave se prueban en staging.
 * El freno, el verify y la reversion: test-comunidades-publicar-una-vez-migracion-sql.ts.
 *
 * Correr: pnpm exec tsx --test scripts/test-comunidades-publicar-una-vez-sql.ts
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { sinDejarHuella, sola } from "./lib/probar-migracion";
import { comoUsuario, crearBaseConOrganizadores, esperaError, nuevaComunidad, nuevoMiembro, nuevoPerfil } from "./lib/pglite-comunidades";

interface Publicada { id: string; created_at: string }
interface Envio { comunidad: string; texto?: string; madre?: string; imagenes?: string[]; clave?: string | null }
interface Cuenta { filas: number; cuotas: number; avisos: number }

const YA_USADA = /^Ese envio ya se publico con otro contenido\.$/;

let db: PGlite;
before(async () => { db = await crearBaseConOrganizadores(); });
after(async () => { await db?.close(); });

// --- Ayudantes de esta prueba ------------------------------------------------

/** Publica o comenta como lo pide PostgREST: por nombre, y lo que no viene no se manda. */
async function publicar(quien: string | null, e: Envio): Promise<Publicada> {
  const args: [string, unknown][] = [["p_community_id", e.comunidad], ["p_texto", e.texto ?? "Se vende pan"]];
  if (e.madre !== undefined) args.push(["p_parent_post_id", e.madre]);
  if (e.imagenes !== undefined) args.push(["p_imagenes", e.imagenes]);
  if (e.clave !== undefined) args.push(["p_clave", e.clave]);
  const lista = args.map(([nombre], i) => `${nombre} => $${i + 1}`).join(", ");
  const { rows } = await comoUsuario(db, quien, () =>
    db.query<{ r: Publicada }>(`select public.publicar_en_comunidad(${lista}) as r`, args.map(([, v]) => v)));
  return sola(rows).r;
}
/** Lo que hay de una comunidad y de una persona: filas del muro, asientos de cuota y avisos que recibio. */
const cuenta = async (comunidad: string, autor: string, avisado: string = autor): Promise<Cuenta> =>
  sola((await db.query<Cuenta>(
    `select (select count(*)::int from public.community_posts where community_id = $1) as filas,
            (select count(*)::int from public.community_post_quota where user_id = $2) as cuotas,
            (select count(*)::int from public.notifications where user_id = $3) as avisos`,
    [comunidad, autor, avisado])).rows);
/** Una comunidad con su owner y un miembro. */
async function vecindario(): Promise<{ comunidad: string; owner: string; ana: string }> {
  const owner = await nuevoPerfil(db);
  const ana = await nuevoPerfil(db);
  const comunidad = await nuevaComunidad(db, owner);
  await nuevoMiembro(db, comunidad, ana);
  return { comunidad, owner, ana };
}
const foto = (comunidad: string, autor: string, n = 0) => `${comunidad}/${autor}/foto-${n}.webp`;

// --- Repetir un envio ----------------------------------------------------------

test("repetir con la misma clave devuelve la publicacion que ya estaba, sin gastar otra cuota", async () => {
  const { comunidad, ana } = await vecindario();
  const envio = { comunidad, texto: "Se vende pan", imagenes: [foto(comunidad, ana)], clave: randomUUID() };

  const primera = await publicar(ana, envio);
  const segunda = await publicar(ana, envio);

  assert.deepEqual(segunda, primera);
  assert.deepEqual(await cuenta(comunidad, ana), { filas: 1, cuotas: 1, avisos: 0 });
});

test("repetir un comentario no deja dos, no avisa dos veces y el hilo cuenta uno", async () => {
  const { comunidad, owner, ana } = await vecindario();
  const { id: madre } = await publicar(owner, { comunidad, texto: "Quien sabe de plomeria?" });
  const envio = { comunidad, texto: "Yo", madre, clave: randomUUID() };

  const primera = await publicar(ana, envio);
  const segunda = await publicar(ana, envio);

  assert.deepEqual(segunda, primera);
  assert.deepEqual(await cuenta(comunidad, ana, owner), { filas: 2, cuotas: 1, avisos: 1 });
  const { n } = sola((await db.query<{ n: number }>(
    "select comentarios_count as n from public.community_posts where id = $1", [madre])).rows);
  assert.equal(n, 1);
});

test("el texto se compara ya recortado: los espacios de las orillas no lo vuelven otro envio", async () => {
  const { comunidad, ana } = await vecindario();
  const clave = randomUUID();
  const primera = await publicar(ana, { comunidad, texto: "Hola", clave });
  assert.deepEqual(await publicar(ana, { comunidad, texto: "  Hola  ", clave }), primera);
});

test("la ultima publicacion del dia tambien se puede repetir: no contesta que se acabo la cuota", async () => {
  const { comunidad, ana } = await vecindario();
  for (let i = 0; i < 9; i++) await publicar(ana, { comunidad, texto: `Aviso ${i}` });
  const ultima = { comunidad, texto: "La decima", clave: randomUUID() };
  const primera = await publicar(ana, ultima);

  assert.deepEqual(await publicar(ana, ultima), primera);
  await esperaError(publicar(ana, { comunidad, texto: "La once", clave: randomUUID() }),
    /^Llegaste al limite de 10 publicaciones en 24 horas\.$/, "23514");
  assert.deepEqual(await cuenta(comunidad, ana), { filas: 10, cuotas: 10, avisos: 0 });
});

test("si moderacion la oculto entre los dos envios, repetir no la publica otra vez", async () => {
  const { comunidad, ana } = await vecindario();
  const envio = { comunidad, clave: randomUUID() };
  const primera = await publicar(ana, envio);
  await db.query("update public.community_posts set is_hidden = true where id = $1", [primera.id]);

  assert.deepEqual(await publicar(ana, envio), primera);
  const { rows } = await db.query<{ id: string; is_hidden: boolean }>(
    "select id, is_hidden from public.community_posts where community_id = $1", [comunidad]);
  assert.deepEqual(rows, [{ id: primera.id, is_hidden: true }]);
});

test("si su autora la elimino entre los dos envios, repetir la publica de nuevo: otro id y otra cuota", async () => {
  const { comunidad, ana } = await vecindario();
  const envio = { comunidad, clave: randomUUID() };
  const primera = await publicar(ana, envio);
  await comoUsuario(db, ana, () => db.query("select public.eliminar_publicacion_comunidad($1)", [primera.id]));

  const segunda = await publicar(ana, envio);
  assert.notEqual(segunda.id, primera.id);
  assert.deepEqual(await cuenta(comunidad, ana), { filas: 1, cuotas: 2, avisos: 0 });
  // Y la clave ya es la de la nueva.
  assert.deepEqual(await publicar(ana, envio), segunda);
});

test("una eliminada que se conserva con su fecha cuenta como eliminada", async () => {
  const { comunidad, ana } = await vecindario();
  const envio = { comunidad, clave: randomUUID() };
  // La columna que agrega 20261223140000: esta funcion sirve antes y despues de aplicarla.
  await sinDejarHuella(db, async () => {
    await db.exec("alter table public.community_posts add column eliminada_at timestamptz");
    const primera = await publicar(ana, envio);
    assert.deepEqual(await publicar(ana, envio), primera, "con la columna vacia, repetir devuelve la misma");
    await db.query("update public.community_posts set is_hidden = true, eliminada_at = now() where id = $1", [primera.id]);

    const segunda = await publicar(ana, envio);
    assert.notEqual(segunda.id, primera.id);
    const { rows } = await db.query<{ id: string }>(
      "select id from public.community_posts where community_id = $1 and not is_hidden", [comunidad]);
    assert.deepEqual(rows, [{ id: segunda.id }]);
  });
});

// --- Lo que una clave no permite -------------------------------------------------

test("la misma clave con otro contenido no publica nada", async () => {
  const { comunidad, owner, ana } = await vecindario();
  const otra = await nuevaComunidad(db, owner);
  await nuevoMiembro(db, otra, ana);
  const { id: madre } = await publicar(owner, { comunidad, texto: "Hilo" });
  const clave = randomUUID();
  const envio: Envio = { comunidad, texto: "Hola", imagenes: [foto(comunidad, ana)], clave };
  await publicar(ana, envio);
  const antes = await cuenta(comunidad, ana);

  const distintos: Envio[] = [
    { ...envio, texto: "Hola a todos" },
    { ...envio, imagenes: [] },
    { ...envio, imagenes: [foto(comunidad, ana, 1)] },
    { ...envio, madre },
    { ...envio, comunidad: otra, imagenes: [foto(otra, ana)] },
  ];
  for (const distinto of distintos) await esperaError(publicar(ana, distinto), YA_USADA, "22023");
  assert.deepEqual(await cuenta(comunidad, ana), antes);
  assert.equal((await cuenta(otra, ana)).filas, 0);
});

test("la clave de otra persona no sirve para nada: cada quien publica lo suyo", async () => {
  const { comunidad, owner, ana } = await vecindario();
  const envio = { comunidad, texto: "Hola", clave: randomUUID() };
  const deAna = await publicar(ana, envio);
  const deOwner = await publicar(owner, envio);

  assert.notEqual(deOwner.id, deAna.id);
  const { rows } = await db.query<{ author_id: string }>(
    "select author_id from public.community_posts where id = any($1::uuid[]) order by author_id", [[deAna.id, deOwner.id]]);
  assert.deepEqual(rows.map((r) => r.author_id), [ana, owner].sort());
});

test("la clave no decide el id: sin su asiento, la misma clave es otra publicacion", async () => {
  const { comunidad, ana } = await vecindario();
  const clave = randomUUID();
  const { id } = await publicar(ana, { comunidad, clave });
  assert.notEqual(id, clave);
  // Sin el asiento, que se borra a las 48 h, la misma clave es un envio nuevo.
  await db.query("delete from public.community_post_quota where user_id = $1", [ana]);
  assert.notEqual((await publicar(ana, { comunidad, clave })).id, id);
});

test("repetir pasa por las mismas puertas: quien ya no esta no recibe nada", async () => {
  const { comunidad, owner, ana } = await vecindario();
  const envio = { comunidad, clave: randomUUID() };
  await publicar(ana, envio);
  await esperaError(publicar(null, envio), /^Necesitas iniciar sesion\.$/, "42501");

  await db.query("update public.profiles set is_hidden = true where id = $1", [ana]);
  await esperaError(publicar(ana, envio), /^Tu cuenta esta suspendida\.$/, "42501");
  await db.query("update public.profiles set is_hidden = false where id = $1", [ana]);

  await db.query("update public.community_members set left_at = now() where community_id = $1 and user_id = $2", [comunidad, ana]);
  await esperaError(publicar(ana, envio), /^Unete a la comunidad para publicar\.$/, "42501");

  await comoUsuario(db, owner, () => db.query("select public.archivar_comunidad($1)", [comunidad]));
  await esperaError(publicar(ana, envio), /^Esa comunidad no esta disponible\.$/, "P0002");
});

// --- Las paginas de antes ----------------------------------------------------------

test("sin clave todo sigue igual: dos envios iguales son dos publicaciones", async () => {
  const { comunidad, ana } = await vecindario();
  const ids = [
    await publicar(ana, { comunidad, imagenes: [] }),
    await publicar(ana, { comunidad, imagenes: [] }),
    await publicar(ana, { comunidad, imagenes: [], clave: null }),
  ].map((p) => p.id);
  assert.equal(new Set(ids).size, 3);
  assert.deepEqual(await cuenta(comunidad, ana), { filas: 3, cuotas: 3, avisos: 0 });
});
