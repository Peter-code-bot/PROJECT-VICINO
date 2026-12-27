// PostgreSQL en WASM, sin red, cuentas ni llaves reales.
//
// 20261231001300_lista_de_tiendas_con_clave: que tiendas pueden conectar sus redes lo cambia solo el servidor, que antes pide la
// clave del panel, y a nombre de un administrador. Con la pura sesion de uno ya no se puede. Las reglas, la lista y lo que queda
// en la bitacora son los de siempre. Cuales estan se le dice tambien solo al servidor, y sale de la lista, no de la bitacora.
//
//   pnpm exec tsx scripts/test-lista-de-tiendas-con-clave-sql.ts
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { aplicar, leerDelRepo, revertir } from "./lib/pglite-moderacion";
import {
  ADMIN, AL_DIA, AVISOS, A_TODOS, CON_CLAVE, MIGRACION, REVERSION, REVERSION_DE_CON_CLAVE, SOLTAR, crearBaseDeRedes, foto, lasQueSiguen, llamar,
  nuevaTienda, ponerEnLaLista, rechaza, type Fila, type Papel,
} from "./lib/pglite-redes";

const HABILITAR = "habilitar_redes_de_vendedor";
/** La de antes, que sabe quien es por su sesion, y la que recibe quien lo pide. */
const DE_ANTES = `public.${HABILITAR}(uuid,boolean)`;
const CON_QUIEN = `public.${HABILITAR}(uuid,uuid,boolean)`;
/** La que dice cuales estan. */
const LA_LISTA = "tiendas_habilitadas_para_redes";
const CUALES = `public.${LA_LISTA}()`;
const NO_LLEGA = /^permission denied for function/;

/** Las de «Mis redes» que ya estaban, en su orden. */
const LAS_DE_ANTES = [MIGRACION, SOLTAR, AVISOS, AL_DIA, A_TODOS];

/** La base con esta y las que siguieron, y la misma sin esta. */
let db: PGlite;
let deAntes: PGlite;
/** La primera, recien puesta esta y sin las que siguieron. */
let recienPuesta: Awaited<ReturnType<typeof foto>>;

async function crear(...migraciones: string[]): Promise<PGlite> {
  const base = await crearBaseDeRedes();
  for (const migracion of migraciones) await aplicar(base, migracion);
  return base;
}

before(async () => {
  [db, deAntes] = [await crear(...LAS_DE_ANTES, CON_CLAVE), await crear(...LAS_DE_ANTES)];
  recienPuesta = await foto(db);
  for (const siguiente of lasQueSiguen(CON_CLAVE)) await aplicar(db, siguiente);
});
after(async () => { await Promise.all([db?.close(), deAntes?.close()]); });

const filas = async <T = Fila>(sql: string, valores: unknown[] = [], base = db) => (await base.query<T>(sql, valores)).rows;
/** Lo que pide el servidor despues de comprobar la clave. */
const cambiar = (p_negocio_id: string | null, p_habilitado: boolean | null, p_actor_id: string | null = ADMIN) =>
  llamar<null>(db, "service_role", null, HABILITAR, { p_actor_id, p_negocio_id, p_habilitado });
const puede = (tienda: string, base = db) => llamar<boolean>(base, "authenticated", tienda, "puedo_conectar_redes");
const fueraDeLaLista = (base = db) => nuevaTienda(base, { piloto: false });
const enLaLista = (tienda: string) => filas("select habilitado, habilitado_por from redes_privadas.habilitados where negocio_id = $1", [tienda]);
const renglones = (tienda: string) =>
  filas("select actor_id, action, target_type, metadata from public.audit_log where target_id = $1 order by created_at", [tienda]);
async function conElRol(rol: "admin" | "moderator"): Promise<string> {
  const persona = await fueraDeLaLista();
  await filas("insert into public.user_roles values ($1, $2)", [persona, rol]);
  return persona;
}

test("con la pura sesion de un administrador ya no se puede, y a la de antes no llega ni el servidor", async () => {
  const tienda = await fueraDeLaLista();
  const deFuera: Array<[Papel, string | null]> = [["anon", null], ["authenticated", tienda], ["authenticated", ADMIN]];
  const cambio = { p_negocio_id: tienda, p_habilitado: true };
  for (const [papel, persona] of deFuera) await rechaza(llamar(db, papel, persona, HABILITAR, { p_actor_id: ADMIN, ...cambio }), "42501", NO_LLEGA);
  for (const [papel, persona] of [...deFuera, ["service_role", null] as const]) await rechaza(llamar(db, papel, persona, HABILITAR, cambio), "42501", NO_LLEGA);
  assert.deepEqual([await puede(tienda), await enLaLista(tienda), await renglones(tienda)], [false, [], []]);
});

test("el servidor la cambia a nombre de quien administra, y la bitacora dice quien fue", async () => {
  const [tienda, otra, otro] = [await fueraDeLaLista(), await nuevaTienda(db), await conElRol("admin")];
  const cambios = [[ADMIN, true], [otro, false], [otro, true]] as const;
  for (const [quien, habilitado] of cambios) {
    await cambiar(tienda, habilitado, quien);
    assert.equal(await puede(tienda), habilitado);
    assert.deepEqual(await enLaLista(tienda), [{ habilitado, habilitado_por: quien }]);
  }
  assert.deepEqual(await renglones(tienda), cambios.map(([actor_id, habilitado]) =>
    ({ actor_id, action: "redes.habilitar", target_type: "profile", metadata: { habilitado } })), "el mismo renglon de siempre");
  assert.equal(await puede(otra), true, "a las demas no las toca");
});

test("solo a nombre de un administrador", async () => {
  const [tienda, enPiloto, moderador] = [await fueraDeLaLista(), await nuevaTienda(db), await conElRol("moderator")];
  for (const quien of [tienda, moderador, randomUUID()]) {
    await rechaza(cambiar(tienda, true, quien), "42501", "Solo un administrador puede habilitar esto.");
    await rechaza(cambiar(enPiloto, false, quien), "42501", "Solo un administrador puede habilitar esto.");
  }
  await rechaza(cambiar(tienda, true, null), "22023");
  assert.deepEqual([await puede(tienda), await renglones(tienda), await puede(enPiloto)], [false, [], true]);

  // En Supabase, sin sesion, has_role contesta que no de cualquiera: no puede depender de ella.
  const [{ def }] = (await filas<{ def: string }>("select pg_get_functiondef('public.has_role(uuid,public.app_role)'::regprocedure) as def")) as [{ def: string }];
  await db.exec("create or replace function public.has_role(_user_id uuid, _role public.app_role) returns boolean language sql stable security definer as 'select false'");
  try {
    await cambiar(tienda, true);
  } finally {
    await db.exec(def);
  }
  assert.equal(await puede(tienda), true);
});

test("las reglas son las de siempre: entra solo quien vende, y sale tambien quien ya no", async () => {
  const [tienda, sinTienda] = [await nuevaTienda(db), await nuevaTienda(db, { vende: false, piloto: false })];
  const NO_VENDE = "Ese perfil no existe o no tiene el modo vendedor activo.";
  await filas("update public.profiles set es_vendedor = false where id = $1", [tienda]);
  await rechaza(cambiar(tienda, true), "22023", NO_VENDE);
  await cambiar(tienda, false);
  await filas("update public.profiles set es_vendedor = true where id = $1", [tienda]);
  assert.equal(await puede(tienda), false, "sacarla vale aunque ya no vendiera");
  for (const [quien, valor] of [[sinTienda, true], [randomUUID(), true], [randomUUID(), false], [null, true], [tienda, null]] as const) {
    await rechaza(cambiar(quien, valor), "22023", NO_VENDE);
  }
});

test("cuales estan se le dice al servidor y a nadie mas: la ultima que se agrego primero, y lo que se anote en la bitacora no la cambia", async () => {
  const base = await crear(...LAS_DE_ANTES, CON_CLAVE);
  try {
    const cuales = () => llamar<string[]>(base, "service_role", null, LA_LISTA);
    assert.deepEqual(await cuales(), [], "vacia, y no nula");
    const [ana, beto, caro] = [await nuevaTienda(base), await nuevaTienda(base), await nuevaTienda(base)];
    // Cada una con su hora: dos cambios seguidos pueden caer en la misma.
    for (const [i, tienda] of [caro, ana, beto].entries()) {
      await filas("update redes_privadas.habilitados set updated_at = now() - make_interval(mins => $2) where negocio_id = $1", [tienda, i + 1], base);
    }
    assert.deepEqual(await cuales(), [caro, ana, beto]);
    await ponerEnLaLista(base, ana, false);
    await ponerEnLaLista(base, beto, true);
    assert.deepEqual(await cuales(), [beto, caro]);

    // En la bitacora tambien escribe un administrador con su sesion.
    for (const [tienda, habilitado] of [[caro, false], [ana, true]] as const) {
      await filas("insert into public.audit_log (actor_id, action, target_type, target_id, metadata) values ($1, 'redes.habilitar', 'profile', $2, $3)", [ADMIN, tienda, { habilitado }], base);
    }
    assert.deepEqual(await cuales(), [beto, caro]);
    for (const [papel, persona] of [["anon", null], ["authenticated", caro], ["authenticated", ADMIN]] as const) {
      await rechaza(llamar(base, papel, persona, LA_LISTA), "42501", NO_LLEGA);
    }
  } finally {
    await base.close();
  }
});

// --- Aplicarla y quitarla ---

test("agrega dos funciones y a la de antes le quita quien la llame: nada mas", async () => {
  const [ahora, antes] = [recienPuesta, await foto(deAntes)];
  const cual = ({ funciones }: typeof antes, firma: string) => funciones.find((una) => una.firma === firma)!;
  const [nueva, lista] = [cual(ahora, CON_QUIEN), cual(ahora, CUALES)];
  assert.deepEqual([nueva.permisos, lista.permisos, cual(ahora, DE_ANTES).permisos, cual(antes, DE_ANTES).permisos],
    ["postgres:EXECUTE service_role:EXECUTE", "postgres:EXECUTE service_role:EXECUTE", "postgres:EXECUTE", "authenticated:EXECUTE postgres:EXECUTE"]);
  // Ningun dato se puede omitir: con los que le llegan, PostgREST sabe cual de las dos es.
  assert.match(nueva.forma, /search_path="" p_actor_id uuid, p_negocio_id uuid, p_habilitado boolean void$/);
  // Un solo valor: si contestara filas, PostgREST las cortaria en mil.
  assert.match(lista.forma, /^t s search_path="" +uuid\[\]$/);
  for (const { nota } of [nueva, lista]) assert.match(nota ?? "", /Solo la llama el servidor/);
  assert.match(cual(ahora, DE_ANTES).nota ?? "", /^Sin uso/);
  const comoEstaba = ahora.funciones.filter(({ firma }) => firma !== CON_QUIEN && firma !== CUALES)
    .map((una) => (una.firma === DE_ANTES ? { ...una, permisos: cual(antes, DE_ANTES).permisos, nota: cual(antes, DE_ANTES).nota } : una));
  assert.deepEqual(comoEstaba, antes.funciones);
  for (const que of ["esquemas", "columnas", "restricciones", "indices", "tareas", "permisos"] as const) assert.deepEqual(ahora[que], antes[que], que);
});

test("el texto no lleva ninguna orden de borrar, ni su propia transaccion", async () => {
  const sql = await leerDelRepo(CON_CLAVE);
  assert.doesNotMatch(sql, /\b(?:delete|drop|truncate)\b/i);
  assert.doesNotMatch(sql, /^\s*(?:begin|commit)\s*;/im);
});

test("aplicarla otra vez no cambia nada, y repetir la que hizo a la de antes no le devuelve el permiso", async () => {
  const base = await crear(...LAS_DE_ANTES, CON_CLAVE);
  try {
    await ponerEnLaLista(base, await nuevaTienda(base), false);
    const todo = async () => ({ ...(await foto(base)), lista: await filas("select * from redes_privadas.habilitados order by 1", [], base), bitacora: await filas("select * from public.audit_log order by created_at", [], base) });
    const primera = await todo();
    assert.equal(primera.lista.length, 1);
    await aplicar(base, CON_CLAVE);
    assert.deepEqual(await todo(), primera);
    await rechaza(aplicar(base, MIGRACION), "P0001");
    assert.deepEqual(await todo(), primera);
  } finally {
    await base.close();
  }
});

/** Deja esa funcion con otro cuerpo, o la crea si no estaba. Contesta como regresarla a como era. */
async function cambiada(base: PGlite, firma: string): Promise<string> {
  const [{ def }] = (await filas<{ def: string | null }>("select pg_get_functiondef(to_regprocedure($1)) as def", [firma], base)) as [{ def: string | null }];
  await base.exec(def ? def.replace("AS $function$", (inicio) => `${inicio}\n  -- Otra cosa.`) : `create function ${firma} returns void language sql as ''`);
  return def ?? `drop function ${firma}`;
}

test("si alguna no es la que se reviso, o falta la de antes, no se aplica nada", async () => {
  const base = await crear();
  try {
    await rechaza(aplicar(base, CON_CLAVE), "P0001", /habilitar_redes_de_vendedor\(uuid,boolean\).*no esta/);
    await aplicar(base, MIGRACION);
    for (const firma of [DE_ANTES, CON_QUIEN, CUALES]) {
      const regresar = await cambiada(base, firma);
      const antes = await foto(base);
      const error = await rechaza(aplicar(base, CON_CLAVE), "P0001");
      assert.ok(error.message.includes(firma), error.message);
      assert.deepEqual(await foto(base), antes);
      await base.exec(regresar);
    }
    await aplicar(base, CON_CLAVE);
  } finally {
    await base.close();
  }
});

test("la reversion deja la base como estaba, sin tocar la lista; se puede repetir, y la migracion vuelve a entrar", async () => {
  const base = await crear();
  try {
    const sinNinguna = await foto(base);
    await aplicar(base, MIGRACION);
    const antes = await foto(base);
    await aplicar(base, CON_CLAVE);
    const tienda = await nuevaTienda(base);
    const conEsta = await foto(base);
    await rechaza(revertir(base, REVERSION), "P0001", /20261231001300/);
    assert.deepEqual([await foto(base), await puede(tienda, base)], [conEsta, true], "va antes que la de donde sale la de antes");

    // Si alguien cambio una de las nuevas, no se pierde ese cambio.
    for (const firma of [CON_QUIEN, CUALES]) {
      const regresar = await cambiada(base, firma);
      const error = await rechaza(revertir(base, REVERSION_DE_CON_CLAVE), "P0001");
      assert.ok(error.message.includes(firma), error.message);
      await base.exec(regresar);
      assert.deepEqual(await foto(base), conEsta);
    }

    for (let vez = 0; vez < 2; vez++) {
      await revertir(base, REVERSION_DE_CON_CLAVE);
      assert.deepEqual(await foto(base), antes);
    }
    assert.equal(await puede(tienda, base), true, "la lista se queda");
    const conSuSesion = () => llamar(base, "authenticated", ADMIN, HABILITAR, { p_negocio_id: tienda, p_habilitado: false });
    await conSuSesion();
    assert.equal(await puede(tienda, base), false);

    await aplicar(base, CON_CLAVE);
    assert.deepEqual(await foto(base), conEsta);
    await rechaza(conSuSesion(), "42501", NO_LLEGA);
    for (const reversion of [REVERSION_DE_CON_CLAVE, REVERSION]) await revertir(base, reversion);
    assert.deepEqual(await foto(base), sinNinguna);
  } finally {
    await base.close();
  }
});
