// PostgreSQL en WASM, sin red, cuentas ni llaves reales.
//
// 20261231000700_redes_abrir_a_todos: un ajuste que deja conectar sus redes a cualquier tienda, este o no en la lista. Nace
// apagado, lo mueve solo el servidor a nombre de un administrador, deja su renglon, y apagarlo no desconecta a nadie.
//
//   pnpm exec tsx scripts/test-redes-abrir-a-todos-sql.ts
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, afterEach, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { aplicar, leerDelRepo, revertir } from "./lib/pglite-moderacion";
import {
  ADMIN, AL_DIA, AVISOS, A_TODOS, MIGRACION, PAPELES, REVERSION, REVERSION_DE_A_TODOS, SOLTAR, TEXTOS, cargarCofre, como, crearBaseDeRedes, foto,
  lasQueSiguen, llamar, nuevaTienda, pagina, pasosEn, rechaza, telefono, type Cofre, type Fila,
} from "./lib/pglite-redes";

const EN_EL_PILOTO = "redes_privadas.en_el_piloto(uuid)";
const ABRIR = "public.abrir_redes_a_todos(uuid,boolean)";
const ABIERTAS = "public.redes_abiertas_a_todos()";

let cofre: Cofre;
/** La base con todo, hasta las que siguieron, y la misma sin esta migracion. */
let db: PGlite;
let deAntes: PGlite;
/** La primera, recien puesta esta y sin las que siguieron: lo que cambia es solo de ella. */
let recienPuesta: Awaited<ReturnType<typeof forma>>;

async function crear(...migraciones: string[]): Promise<PGlite> {
  const base = await crearBaseDeRedes();
  for (const migracion of migraciones) await aplicar(base, migracion);
  return base;
}

before(async () => {
  cofre = await cargarCofre();
  const deAntesDeEsta = [MIGRACION, SOLTAR, AVISOS, AL_DIA];
  [db, deAntes] = [await crear(...deAntesDeEsta, A_TODOS), await crear(...deAntesDeEsta)];
  recienPuesta = await forma(db);
  for (const siguiente of lasQueSiguen(A_TODOS)) await aplicar(db, siguiente);
});
after(async () => { await Promise.all([db?.close(), deAntes?.close()]); });

const filas = async <T = Fila>(sql: string, valores: unknown[] = [], base = db) => (await base.query<T>(sql, valores)).rows;
const abrir = (p_abierto: boolean | null, p_actor_id: string | null = ADMIN, base = db) =>
  llamar<null>(base, "service_role", null, "abrir_redes_a_todos", { p_actor_id, p_abierto });
const abiertas = (base = db) => llamar<boolean>(base, "service_role", null, "redes_abiertas_a_todos");
const puede = (tienda: string, base = db) => llamar<boolean>(base, "authenticated", tienda, "puedo_conectar_redes");
const renglones = () => filas("select actor_id, target_type, target_id, metadata from public.audit_log where action = 'redes.abrir_a_todos' order by created_at");
const fueraDeLaLista = (base = db) => nuevaTienda(base, { piloto: false });
/** Todo lo que la migracion puede tocar, con las funciones de su esquema, que la foto no trae. */
const forma = async (base = db) => ({
  ...(await foto(base)),
  privadas: await filas<{ firma: string; cuerpo: string }>(`
    select p.oid::regprocedure::text as firma, md5(replace(p.prosrc, chr(13), '')) as cuerpo, p.proacl::text as permisos, p.proconfig, p.provolatile, p.prosecdef
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'redes_privadas' order by 1`, [], base),
});

/** Cada prueba empieza con la lista mandando, que es como nace. */
afterEach(async () => {
  await abrir(false);
  await filas("delete from public.audit_log where action = 'redes.abrir_a_todos'");
});

test("nace apagado: puede quien esta en la lista, y nadie mas", async () => {
  assert.equal(await abiertas(), false);
  const [enLaLista, otra] = [await nuevaTienda(db), await fueraDeLaLista()];
  assert.deepEqual([await puede(enLaLista), await puede(otra)], [true, false]);
  await rechaza(pasosEn(db, cofre).empezar(otra, "messenger"), "42501", TEXTOS.noDisponible);
});

test("prendido, conecta de principio a fin cualquiera que venda, tambien quien se habia quitado de la lista", async () => {
  const pasos = pasosEn(db, cofre);
  const [nunca, quitada] = [await fueraDeLaLista(), await nuevaTienda(db)];
  await llamar(db, "authenticated", ADMIN, "habilitar_redes_de_vendedor", { p_negocio_id: quitada, p_habilitado: false });
  await abrir(true);
  assert.equal(await abiertas(), true);
  for (const tienda of [nunca, quitada]) {
    assert.equal(await puede(tienda), true);
    assert.ok((await pasos.conectar(tienda, "messenger", pagina())).canal);
    assert.ok((await pasos.conectar(tienda, "whatsapp", telefono())).canal);
  }
  assert.deepEqual(await filas("select negocio_id from redes_privadas.habilitados where negocio_id = $1", [nunca]), [], "la lista no se toca");
});

test("las demas reglas siguen: quien no vende no puede, y una cuenta suspendida tampoco", async () => {
  await abrir(true);
  const [sinTienda, suspendida] = [await nuevaTienda(db, { vende: false, piloto: false }), await fueraDeLaLista()];
  const pasos = pasosEn(db, cofre);
  assert.equal(await puede(sinTienda), false);
  await rechaza(pasos.empezar(sinTienda, "whatsapp"), "42501", TEXTOS.noDisponible);
  await rechaza(pasos.empezar(randomUUID(), "whatsapp"), "42501", TEXTOS.noDisponible);

  const cuenta = pagina();
  const { viaje } = await pasos.hastaConfirmar(suspendida, "messenger", [cuenta]);
  await filas("update public.profiles set is_hidden = true where id = $1", [suspendida]);
  await rechaza(pasos.empezar(suspendida, "whatsapp"), "55000", TEXTOS.suspendida);
  await rechaza(pasos.terminar(viaje, cuenta.cuenta_id), "55000", TEXTOS.suspendida);
});

test("apagarlo no desconecta a quien ya conecto: sigue con su llave y la puede soltar, pero no conecta otra vez", async () => {
  const pasos = pasosEn(db, cofre);
  const [tienda, enLaLista] = [await fueraDeLaLista(), await nuevaTienda(db)];
  await abrir(true);
  const cuenta = pagina();
  const { canal, llave } = await pasos.conectar(tienda, "messenger", cuenta);
  await pasos.anotar(llave.id, "bien");
  const { viaje: aMedias } = await pasos.hastaConfirmar(tienda, "whatsapp", [telefono()]);
  const suya = () => filas("select * from public.canales_meta where id = $1", [canal]);
  const antes = await suya();

  await abrir(false);
  assert.deepEqual(await suya(), antes);
  assert.equal((await pasos.leer("messenger", canal, tienda))!.llave_id, llave.id);
  assert.equal(await pasos.anotar(llave.id, "falta_permiso"), true, "se sigue revisando");
  assert.deepEqual([await puede(tienda), await puede(enLaLista)], [false, true]);
  await rechaza(pasos.empezar(tienda, "messenger"), "42501", TEXTOS.noDisponible);
  await rechaza(pasos.terminar(aMedias, "1"), "42501", TEXTOS.noDisponible);
  assert.equal(await pasos.desconectar(tienda, "messenger", canal), true);
});

test("cada cambio deja un renglon con quien lo hizo; repetirlo no deja otro", async () => {
  const otro = await fueraDeLaLista();
  await filas("insert into public.user_roles values ($1, 'admin')", [otro]);
  for (const [abierto, quien] of [[true, ADMIN], [true, otro], [false, otro], [false, ADMIN]] as const) await abrir(abierto, quien);
  assert.deepEqual(await renglones(), [[true, ADMIN], [false, otro]].map(([abierto, actor_id]) =>
    ({ actor_id, target_type: "redes", target_id: "todas", metadata: { abierto } })));
});

test("solo a nombre de un administrador, y diciendo que", async () => {
  const [tienda, moderador] = [await nuevaTienda(db), await fueraDeLaLista()];
  await filas("insert into public.user_roles values ($1, 'moderator')", [moderador]);
  for (const quien of [tienda, moderador, randomUUID()]) await rechaza(abrir(true, quien), "42501", "Solo un administrador puede cambiar esto.");
  await rechaza(abrir(true, null), "22023");
  await rechaza(abrir(null), "22023");
  assert.deepEqual([await abiertas(), await renglones()], [false, []]);

  // En Supabase, sin sesion, has_role contesta que no de cualquiera: no puede depender de ella.
  const [{ def }] = (await filas<{ def: string }>("select pg_get_functiondef('public.has_role(uuid,public.app_role)'::regprocedure) as def")) as [{ def: string }];
  await db.exec("create or replace function public.has_role(_user_id uuid, _role public.app_role) returns boolean language sql stable security definer as 'select false'");
  try {
    await abrir(true);
  } finally {
    await db.exec(def);
  }
  assert.equal(await abiertas(), true);
});

test("con la pura sesion de un administrador no se puede, y a la tabla no llega ni el servidor", async () => {
  const tienda = await nuevaTienda(db);
  const NO = /^permission denied for function/;
  for (const [papel, persona] of [["anon", null], ["authenticated", tienda], ["authenticated", ADMIN]] as const) {
    await rechaza(llamar(db, papel, persona, "abrir_redes_a_todos", { p_actor_id: ADMIN, p_abierto: true }), "42501", NO);
    await rechaza(llamar(db, papel, persona, "redes_abiertas_a_todos"), "42501", NO);
  }
  for (const papel of PAPELES) {
    for (const sql of ["select * from redes_privadas.ajustes", "update redes_privadas.ajustes set abierto_a_todos = true", "insert into redes_privadas.ajustes default values"]) {
      await rechaza(como(db, papel, papel === "authenticated" ? ADMIN : null, sql), "42501");
    }
  }
  assert.equal(await abiertas(), false);
  // Una sola fila, pase lo que pase.
  await rechaza(filas("insert into redes_privadas.ajustes default values"), "23505");
  await rechaza(filas("insert into redes_privadas.ajustes (unico) values (false)"), "23514");
});

// --- Aplicarla y quitarla ---

test("cambia una funcion por dentro, y agrega dos y una tabla: nada mas", async () => {
  const [ahora, antes] = [recienPuesta, await forma(deAntes)];
  assert.deepEqual(ahora.privadas.filter(({ cuerpo }, i) => cuerpo !== antes.privadas[i]?.cuerpo).map(({ firma }) => firma), [EN_EL_PILOTO]);
  const sinCuerpo = (lista: typeof antes.privadas) => lista.map(({ cuerpo: _, ...resto }) => resto);
  assert.deepEqual(sinCuerpo(ahora.privadas), sinCuerpo(antes.privadas), "mismos permisos y search_path");
  const deAntesSon = new Set(antes.funciones.map(({ firma }) => firma));
  assert.deepEqual(ahora.funciones.filter(({ firma }) => deAntesSon.has(firma)), antes.funciones);
  const nuevas = ahora.funciones.filter(({ firma }) => !deAntesSon.has(firma));
  assert.deepEqual(Object.fromEntries(nuevas.map(({ firma, permisos }) => [firma, permisos])),
    { [ABRIR]: "postgres:EXECUTE service_role:EXECUTE", [ABIERTAS]: "postgres:EXECUTE service_role:EXECUTE" });
  assert.deepEqual(nuevas.filter(({ forma }) => !forma.includes('search_path=""')), []);
  for (const que of ["columnas", "restricciones", "indices"] as const) {
    assert.deepEqual(ahora[que].filter((linea) => !linea.includes("ajustes")), antes[que], que);
  }
  for (const que of ["esquemas", "tareas", "permisos"] as const) assert.deepEqual(ahora[que], antes[que], que);
});

test("el texto no lleva ninguna orden de borrar, ni su propia transaccion", async () => {
  const sql = await leerDelRepo(A_TODOS);
  assert.doesNotMatch(sql, /\b(?:delete|drop|truncate)\b/i);
  assert.doesNotMatch(sql, /^\s*(?:begin|commit)\s*;/im);
});

test("aplicarla otra vez no lo mueve, este prendido o apagado", async () => {
  for (const abierto of [true, false]) {
    await abrir(abierto);
    const todo = async () => ({ ...(await forma()), ajustes: await filas("select * from redes_privadas.ajustes") });
    const primera = await todo();
    await aplicar(db, A_TODOS);
    assert.deepEqual(await todo(), primera);
    assert.equal(await abiertas(), abierto);
  }
});

test("con ella puesta, la de donde sale su funcion ya no se repite: se detiene y no cambia nada", async () => {
  await abrir(true);
  const antes = await forma();
  await rechaza(aplicar(db, MIGRACION), "P0001", "redes_privadas: alguna tabla quedo sin RLS");
  assert.deepEqual([await forma(), await abiertas()], [antes, true]);
});

test("si alguna funcion no es la que se reviso, o falta, no se aplica nada", async () => {
  const base = await crear();
  try {
    await rechaza(aplicar(base, A_TODOS), "P0001", /en_el_piloto.*no esta/);
    await aplicar(base, MIGRACION);
    const nuevas: Record<string, string> = {
      [ABRIR]: "(uuid, boolean) returns void language sql as ''", [ABIERTAS]: "() returns boolean language sql as 'select true'",
    };
    for (const firma of [EN_EL_PILOTO, ...Object.keys(nuevas)]) {
      const nombre = firma.slice(0, firma.indexOf("("));
      const [{ def }] = (await filas<{ def: string | null }>("select pg_get_functiondef(to_regprocedure($1)) as def", [firma], base)) as [{ def: string | null }];
      await base.exec(def ? def.replace("AS $function$", (inicio) => `${inicio}\n  -- Otra cosa.`) : `create function ${nombre}${nuevas[firma]}`);
      const antes = await forma(base);
      const error = await rechaza(aplicar(base, A_TODOS), "P0001");
      assert.ok(error.message.includes(nombre), error.message);
      assert.deepEqual(await forma(base), antes, "ni la tabla");
      await base.exec(def ?? `drop function ${firma}`);
    }
    await aplicar(base, A_TODOS);
  } finally {
    await base.close();
  }
});

test("la reversion deja la lista mandando, sin desconectar a nadie; se puede repetir, y la migracion vuelve a entrar apagada", async () => {
  const base = await crear();
  try {
    const sinNinguna = await forma(base);
    await aplicar(base, MIGRACION);
    const antes = await forma(base);
    await aplicar(base, A_TODOS);
    await abrir(true, ADMIN, base);
    const tienda = await fueraDeLaLista(base);
    const { canal } = await pasosEn(base, cofre).conectar(tienda, "messenger", pagina());
    const suya = () => filas("select * from public.canales_meta where id = $1", [canal], base);
    const conectada = await suya();

    const conEsta = await forma(base);
    await rechaza(revertir(base, REVERSION), "P0001", /20261231000700/);
    assert.deepEqual(await forma(base), conEsta, "va antes que la de donde sale su funcion");
    for (let vez = 0; vez < 2; vez++) {
      await revertir(base, REVERSION_DE_A_TODOS);
      assert.deepEqual(await forma(base), antes);
    }
    assert.deepEqual([await suya(), await puede(tienda, base)], [conectada, false]);
    await aplicar(base, A_TODOS);
    assert.deepEqual([await abiertas(base), await puede(tienda, base)], [false, false]);
    for (const reversion of [REVERSION_DE_A_TODOS, REVERSION]) await revertir(base, reversion);
    assert.deepEqual(await forma(base), sinNinguna);
  } finally {
    await base.close();
  }
});
