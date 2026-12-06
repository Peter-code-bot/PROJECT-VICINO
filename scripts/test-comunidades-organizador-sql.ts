/**
 * Migracion de organizadores, seccion "Organizador" (20261207100000): verificar al organizador de una comunidad
 * (solo un admin de VICINO), leer su identidad y buscar comunidades desde el panel de admin, con las funciones
 * REALES de comunidades cargadas en PGlite (scripts/lib/pglite-comunidades.ts). Regla de la insignia (D5):
 * vale mientras organizador_id = owner_id y ese perfil no este oculto.
 *
 * Correr: pnpm exec tsx --test scripts/test-comunidades-organizador-sql.ts
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { bloquear, comoUsuario, crearBaseConOrganizadores, darRol, esperaError, nuevaComunidad, nuevoMiembro,
  nuevoPerfil } from "./lib/pglite-comunidades";

interface Verificada { verificada: boolean }
interface Identidad { organizador_id: string; nombre: string; foto: string | null; verificado_at: Date }
interface FilaAdmin {
  id: string; nombre: string; es_privada: boolean; miembros_count: number; oculta: boolean; archivada: boolean;
  dueno_id: string | null; dueno_nombre: string | null; verificada: boolean; verificada_at: Date | null;
}

// Mensajes exactos de la base (plan, "Mensajes de la base").
const SIN_SESION = /^Necesitas iniciar sesion\.$/;
const SUSPENDIDA = /^Tu cuenta esta suspendida\.$/;
const SOLO_ADMIN = /^Solo un admin de VICINO puede verificar comunidades\.$/;
const NO_DISPONIBLE = /^Esa comunidad no esta disponible\.$/;
const SIN_DUENO = /^Esa comunidad no tiene dueno\.$/;
const FALTAN_DATOS = /^Faltan datos\.$/;

const VERIFICAR_FIRMA = "public.verificar_comunidad_organizador(uuid, boolean)";
const IDENTIDAD_FIRMA = "public.identidad_organizador(uuid)";
const BUSCAR_FIRMA = "public.buscar_comunidades_admin(text, integer)";

let db: PGlite;
before(async () => { db = await crearBaseConOrganizadores(); });
after(async () => { await db?.close(); });

// --- Ayudantes de esta prueba ------------------------------------------------

function sola<T>(rows: T[]): T {
  assert.equal(rows.length, 1, "se esperaba exactamente una fila");
  return rows[0] as T;
}
const fila = async <T>(sql: string, params: unknown[] = []): Promise<T> => sola((await db.query<T>(sql, params)).rows);

const como = <T>(userId: string | null, sql: string, params: unknown[], rol?: Parameters<typeof comoUsuario>[3]) =>
  comoUsuario(db, userId, () => db.query<T>(sql, params), rol);

const pedirVerificar = (u: string | null, comunidad: string | null, verificar: boolean | null) =>
  como<{ r: Verificada }>(u, "select public.verificar_comunidad_organizador($1, $2) as r", [comunidad, verificar]);
const verificar = async (u: string, comunidad: string, si = true): Promise<boolean> =>
  sola((await pedirVerificar(u, comunidad, si)).rows).r.verificada;
const identidad = async (u: string | null, comunidad: string | null): Promise<Identidad[]> =>
  (await como<Identidad>(u, "select * from public.identidad_organizador($1)", [comunidad])).rows;
const buscar = async (u: string | null, texto?: string | null, limite?: number | null): Promise<FilaAdmin[]> =>
  (await como<FilaAdmin>(u, "select * from public.buscar_comunidades_admin($1, $2)",
    [texto === undefined ? "" : texto, limite === undefined ? 30 : limite])).rows;

/** Columnas de organizador guardadas (se leen como postgres). */
const guardado = (comunidad: string) =>
  fila<{ organizador_id: string | null; organizador_verificado_at: Date | null; organizador_verificado_por: string | null }>(
    `select organizador_id, organizador_verificado_at, organizador_verificado_por
       from public.communities where id = $1`, [comunidad]);

async function nuevoAdmin(): Promise<string> {
  const admin = await nuevoPerfil(db);
  await darRol(db, admin, "admin");
  return admin;
}
async function nombrar(comunidad: string, nombre: string, miembros?: number): Promise<void> {
  await db.query("update public.communities set nombre = $2, nombre_norm = lower($2), miembros_count = coalesce($3, miembros_count) where id = $1",
    [comunidad, nombre, miembros ?? null]);
}

// --- Pruebas del plan (Tarea 7, paso 1) ---------------------------------------

test("la insignia sigue al dueno, no a la comunidad", async () => {
  const admin = await nuevoAdmin();
  const a = await nuevoPerfil(db, { nombre: "Ana Organiza" });
  const b = await nuevoPerfil(db);
  const vecino = await nuevoPerfil(db);
  await db.query("update public.profiles set foto = 'ana.jpg' where id = $1", [a]);
  const comunidad = await nuevaComunidad(db, a);
  await nuevoMiembro(db, comunidad, b);

  // Sin verificar no hay identidad.
  assert.deepEqual(await identidad(vecino, comunidad), []);
  assert.equal(await verificar(admin, comunidad), true);
  const g = await guardado(comunidad);
  assert.equal(g.organizador_id, a);
  assert.equal(g.organizador_verificado_por, admin);
  assert.ok(g.organizador_verificado_at instanceof Date);

  const [id] = await identidad(vecino, comunidad);
  assert.ok(id);
  assert.equal(id.organizador_id, a);
  assert.equal(id.nombre, "Ana Organiza");
  assert.equal(id.foto, "ana.jpg");
  assert.deepEqual(id.verificado_at, g.organizador_verificado_at);

  // El mando pasa a B: la insignia se apaga sola, en la identidad y en el panel.
  await db.query("update public.communities set owner_id = $2 where id = $1", [comunidad, b]);
  assert.deepEqual(await identidad(vecino, comunidad), []);
  assert.equal(sola((await buscar(admin)).filter((f) => f.id === comunidad)).verificada, false);
  // La fila guardada sigue apuntando a A hasta que un admin verifique otra vez.
  assert.equal((await guardado(comunidad)).organizador_id, a);

  assert.equal(await verificar(admin, comunidad), true);
  assert.equal((await guardado(comunidad)).organizador_id, b);
  const [idB] = await identidad(vecino, comunidad);
  assert.ok(idB);
  assert.equal(idB.organizador_id, b);

  // Si el mando vuelve a A sin verificar, tampoco hay insignia para A.
  await db.query("update public.communities set owner_id = $2 where id = $1", [comunidad, a]);
  assert.deepEqual(await identidad(vecino, comunidad), []);
});

test("solo un admin verifica", async () => {
  const admin = await nuevoAdmin();
  const moderadorGlobal = await nuevoPerfil(db);
  await darRol(db, moderadorGlobal, "moderator");
  const usuario = await nuevoPerfil(db);
  const owner = await nuevoPerfil(db);
  const comunidad = await nuevaComunidad(db, owner);

  // Ni el dueno, ni un usuario, ni un moderador global.
  for (const quien of [usuario, owner, moderadorGlobal]) {
    await esperaError(pedirVerificar(quien, comunidad, true), SOLO_ADMIN, "42501");
    await esperaError(pedirVerificar(quien, comunidad, false), SOLO_ADMIN, "42501");
  }
  assert.equal((await guardado(comunidad)).organizador_id, null);

  // Orden: sesion, suspension, rol; despues datos y comunidad.
  await esperaError(pedirVerificar(null, comunidad, true), SIN_SESION, "42501");
  await db.query("update public.profiles set is_hidden = true where id = $1", [admin]);
  await esperaError(pedirVerificar(admin, comunidad, true), SUSPENDIDA, "42501");
  await db.query("update public.profiles set is_hidden = false where id = $1", [admin]);
  await esperaError(pedirVerificar(admin, null, true), FALTAN_DATOS, "22023");
  await esperaError(pedirVerificar(admin, comunidad, null), FALTAN_DATOS, "22023");
  await esperaError(pedirVerificar(admin, "00000000-0000-4000-8000-000000000001", true), NO_DISPONIBLE, "P0002");
  await esperaError(pedirVerificar(admin, "00000000-0000-4000-8000-000000000001", false), NO_DISPONIBLE, "P0002");

  assert.equal(await verificar(admin, comunidad), true);
});

test("verificar y quitar: sin dueno, repetido, quitar limpia las tres y cualquier estado", async () => {
  const admin = await nuevoAdmin();
  const owner = await nuevoPerfil(db);
  const comunidad = await nuevaComunidad(db, owner);

  // Repetir no falla; quitar limpia las tres columnas; quitar sin insignia tampoco falla.
  assert.equal(await verificar(admin, comunidad), true);
  assert.equal(await verificar(admin, comunidad), true);
  assert.equal(await verificar(admin, comunidad, false), false);
  assert.deepEqual(await guardado(comunidad),
    { organizador_id: null, organizador_verificado_at: null, organizador_verificado_por: null });
  assert.equal(await verificar(admin, comunidad, false), false);

  // Un admin verifica o quita en cualquier estado.
  const oculta = await nuevaComunidad(db, owner, { oculta: true });
  const archivada = await nuevaComunidad(db, owner, { archivada: true });
  for (const c of [oculta, archivada]) {
    assert.equal(await verificar(admin, c), true);
    assert.equal((await guardado(c)).organizador_id, owner);
    assert.equal(await verificar(admin, c, false), false);
  }

  // Sin dueno no se verifica (22023), pero si se puede quitar.
  const huerfana = await nuevaComunidad(db, owner);
  await verificar(admin, huerfana);
  await db.query("update public.communities set owner_id = null where id = $1", [huerfana]);
  await esperaError(pedirVerificar(admin, huerfana, true), SIN_DUENO, "22023");
  assert.equal((await guardado(huerfana)).organizador_id, owner, "el intento fallido no toca la fila");
  assert.equal(await verificar(admin, huerfana, false), false);
  assert.equal((await guardado(huerfana)).organizador_id, null);
});

test("perfil oculto del organizador apaga la insignia", async () => {
  const admin = await nuevoAdmin();
  const owner = await nuevoPerfil(db);
  const vecino = await nuevoPerfil(db);
  const comunidad = await nuevaComunidad(db, owner);
  await verificar(admin, comunidad);
  assert.equal((await identidad(vecino, comunidad)).length, 1);

  await db.query("update public.profiles set is_hidden = true where id = $1", [owner]);
  assert.deepEqual(await identidad(vecino, comunidad), []);
  assert.equal(sola((await buscar(admin)).filter((f) => f.id === comunidad)).verificada, false);

  // Al volver el perfil, vuelve la insignia sin verificar otra vez.
  await db.query("update public.profiles set is_hidden = false where id = $1", [owner]);
  assert.equal((await identidad(vecino, comunidad)).length, 1);
  assert.equal(sola((await buscar(admin)).filter((f) => f.id === comunidad)).verificada, true);
});

test("bloqueo con el dueno: sin identidad", async () => {
  const admin = await nuevoAdmin();
  const owner = await nuevoPerfil(db);
  const vecino = await nuevoPerfil(db);
  const otro = await nuevoPerfil(db);
  const comunidad = await nuevaComunidad(db, owner);
  await verificar(admin, comunidad);

  assert.equal((await identidad(vecino, comunidad)).length, 1);
  await bloquear(db, vecino, owner);
  assert.deepEqual(await identidad(vecino, comunidad), []);
  assert.equal((await identidad(otro, comunidad)).length, 1);
  await db.query("delete from public.user_blocks");
  await bloquear(db, owner, vecino);
  assert.deepEqual(await identidad(vecino, comunidad), []);
  await db.query("delete from public.user_blocks");

  // Misma regla de visibilidad que detalle_comunidad: sin sesion, o con la comunidad caida, nada;
  // el dueno y los miembros la siguen viendo.
  assert.deepEqual(await identidad(null, comunidad), []);
  assert.deepEqual(await identidad(vecino, null), []);
  assert.deepEqual(await identidad(vecino, "00000000-0000-4000-8000-000000000001"), []);
  assert.equal((await identidad(owner, comunidad)).length, 1);
  await db.query("update public.communities set archived_at = now() where id = $1", [comunidad]);
  assert.deepEqual(await identidad(vecino, comunidad), []);
  assert.equal((await identidad(owner, comunidad)).length, 1);
  await nuevoMiembro(db, comunidad, vecino);
  assert.equal((await identidad(vecino, comunidad)).length, 1);
  await db.query("update public.community_members set left_at = now() where user_id = $1", [vecino]);
  assert.deepEqual(await identidad(vecino, comunidad), []);
});

test("buscar_comunidades_admin solo para admin y escapa comodines", async () => {
  const admin = await nuevoAdmin();
  const moderadorGlobal = await nuevoPerfil(db);
  await darRol(db, moderadorGlobal, "moderator");
  const usuario = await nuevoPerfil(db);
  const owner = await nuevoPerfil(db, { nombre: "Dueno Visible" });

  // Prefijo unico para aislar estas comunidades de las de otras pruebas.
  const p = `zq${Date.now().toString(36)}`;
  const c100 = await nuevaComunidad(db, owner); await nombrar(c100, `${p} 100% real`, 9);
  const cGuion = await nuevaComunidad(db, owner); await nombrar(cGuion, `${p} a_b`, 7);
  const cLetra = await nuevaComunidad(db, owner); await nombrar(cLetra, `${p} axb`, 8);
  const cBarra = await nuevaComunidad(db, owner, { privada: true, oculta: true });
  await nombrar(cBarra, `${p} x\\y`, 7);
  await verificar(admin, cBarra);

  // Solo admin: un usuario, un moderador global y alguien sin sesion no.
  for (const quien of [usuario, moderadorGlobal]) {
    await esperaError(buscar(quien, p), SOLO_ADMIN, "42501");
  }
  await esperaError(buscar(null, p), SIN_SESION, "42501");
  await db.query("update public.profiles set is_hidden = true where id = $1", [admin]);
  await esperaError(buscar(admin, p), SUSPENDIDA, "42501");
  await db.query("update public.profiles set is_hidden = false where id = $1", [admin]);

  // Los comodines de LIKE se buscan como letras.
  assert.deepEqual((await buscar(admin, `${p} 100%`)).map((f) => f.id), [c100]);
  assert.deepEqual((await buscar(admin, "%")).filter((f) => f.nombre.startsWith(p)).map((f) => f.id), [c100]);
  assert.deepEqual((await buscar(admin, `${p} a_b`)).map((f) => f.id), [cGuion]);
  assert.deepEqual((await buscar(admin, `${p} x\\y`)).map((f) => f.id), [cBarra]);
  assert.deepEqual((await buscar(admin, `${p} a`)).map((f) => f.id), [cLetra, cGuion].sort((x, y) =>
    // miembros desc (8 antes que 7)
    x === cLetra ? -1 : y === cLetra ? 1 : 0));
  // Mayusculas, y espacios alrededor se recortan.
  assert.deepEqual((await buscar(admin, `  ${p.toUpperCase()} 100%  `)).map((f) => f.id), [c100]);

  // Orden: miembros descendente y, a igualdad, por id.
  const todas = await buscar(admin, p);
  assert.deepEqual(todas.map((f) => f.id).slice(0, 2), [c100, cLetra]);
  const empatadas = todas.filter((f) => f.miembros_count === 7).map((f) => f.id);
  assert.deepEqual(empatadas, [...empatadas].sort());
  assert.equal(todas.length, 4);

  // Columnas del panel: estado, dueno visible y la insignia con la regla de D5.
  const barra = sola(todas.filter((f) => f.id === cBarra));
  assert.equal(barra.es_privada, true);
  assert.equal(barra.oculta, true);
  assert.equal(barra.archivada, false);
  assert.equal(barra.dueno_id, owner);
  assert.equal(barra.dueno_nombre, "Dueno Visible");
  assert.equal(barra.verificada, true);
  assert.ok(barra.verificada_at instanceof Date);
  const normal = sola(todas.filter((f) => f.id === c100));
  assert.equal(normal.verificada, false);
  assert.equal(normal.verificada_at, null);
  // Sin dueno: dueno_id y dueno_nombre vacios, y sin insignia.
  await db.query("update public.communities set owner_id = null where id = $1", [cBarra]);
  const sinDueno = sola((await buscar(admin, p)).filter((f) => f.id === cBarra));
  assert.equal(sinDueno.dueno_id, null);
  assert.equal(sinDueno.dueno_nombre, null);
  assert.equal(sinDueno.verificada, false);
});

test("buscar_comunidades_admin: texto vacio y limite entre 1 y 50", async () => {
  const admin = await nuevoAdmin();
  const owner = await nuevoPerfil(db);
  for (let i = 0; i < 55; i++) await nuevaComunidad(db, owner);

  assert.equal((await buscar(admin)).length, 30, "limite por omision");
  assert.equal((await buscar(admin, "")).length, 30);
  assert.equal((await buscar(admin, null)).length, 30, "texto nulo lista todo");
  assert.equal((await buscar(admin, "   ")).length, 30, "texto en blanco lista todo");
  assert.equal((await buscar(admin, "", null)).length, 30, "limite nulo es 30");
  assert.equal((await buscar(admin, "", 5)).length, 5);
  assert.equal((await buscar(admin, "", 0)).length, 1, "minimo 1");
  assert.equal((await buscar(admin, "", -3)).length, 1);
  assert.equal((await buscar(admin, "", 500)).length, 50, "maximo 50");
  assert.equal((await buscar(admin, "", 50)).length, 50);
});

test("permisos: solo authenticated en las tres; la fila no se lee por REST", async () => {
  const puede = async (rol: string, funcion: string) =>
    (await fila<{ p: boolean }>("select has_function_privilege($1, $2, 'EXECUTE') as p", [rol, funcion])).p;
  for (const funcion of [VERIFICAR_FIRMA, IDENTIDAD_FIRMA, BUSCAR_FIRMA]) {
    assert.equal(await puede("authenticated", funcion), true, `authenticated no ejecuta ${funcion}`);
    assert.equal(await puede("anon", funcion), false, `anon ejecuta ${funcion}`);
    assert.equal(await puede("public", funcion), false, `public ejecuta ${funcion}`);
  }
  const owner = await nuevoPerfil(db);
  const comunidad = await nuevaComunidad(db, owner);
  await esperaError(como(null, "select public.verificar_comunidad_organizador($1, true)", [comunidad], "anon"),
    /permission denied/, "42501");
  await esperaError(como(null, "select * from public.identidad_organizador($1)", [comunidad], "anon"),
    /permission denied/, "42501");
  await esperaError(como(null, "select * from public.buscar_comunidades_admin('', 30)", [], "anon"),
    /permission denied/, "42501");
  // Las columnas nuevas de communities siguen sin grant para el cliente.
  await esperaError(como(owner, "select organizador_id from public.communities", []), /permission denied/, "42501");
  await esperaError(como(owner, "update public.communities set organizador_id = owner_id where id = $1", [comunidad]),
    /permission denied/, "42501");

  // Verificar escribe con un solo UPDATE (el dueno se lee bajo el candado de la fila) y sin llaves.
  const def = (await fila<{ d: string }>("select pg_get_functiondef($1::regprocedure) as d", [VERIFICAR_FIRMA])).d;
  assert.match(def, /SECURITY DEFINER/);
  assert.ok(!/pg_advisory_xact_lock/.test(def), "verificar no toma llaves");
  assert.match(def, /organizador_id\s*=\s*CASE WHEN p_verificar THEN c\.owner_id/i);
});
