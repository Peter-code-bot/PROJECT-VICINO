// PostgreSQL en WASM, sin red, cuentas ni llaves reales.
//
// 20261228001000_redes_soltar_una_cuenta: lo que Meta manda de una cuenta que su tienda ya solto no se guarda, y lo de antes
// de que la conectara tampoco. Lo que conecto el equipo recibe igual que antes.
//
//   pnpm exec tsx scripts/test-soltar-una-red-sql.ts
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { aplicar, leerDelRepo, revertir } from "./lib/pglite-moderacion";
import {
  ADMIN, MIGRACION, REVERSION, REVERSION_DE_SOLTAR, SOLTAR, avisoDeMeta, cargarCofre, como, crearBaseDeRedes, foto, idDeMeta,
  lasQueSiguen, llamar, nuevaLlave, nuevaTienda, pagina, pasosEn, rechaza, type Cofre, type Fila,
} from "./lib/pglite-redes";

type RedDeMeta = "instagram" | "messenger";
const LAS_DOS = ["instagram", "messenger"] as const;
const INGERIR = "public.meta_ingerir_evento(text,text,jsonb)";
const TERMINAR = "public.terminar_conexion_de_red(uuid,text,text)";
const SECRETO = nuevaLlave();
const CLIENTA = "900000000000001";
const OTRO_CLIENTE = "900000000000002";
const MINUTO = 60_000;
const DIA = 24 * 60 * MINUTO;

let cofre: Cofre;
/** La base con todo, hasta las que siguieron, y la misma sin esta migracion: para comparar lo que contesta cada una. */
let db: PGlite;
let deAntes: PGlite;
/** La primera, recien puesta esta y sin las que siguieron: lo que cambia es solo de ella. */
let recienPuesta: Awaited<ReturnType<typeof foto>>;

async function crear(): Promise<PGlite> {
  const base = await crearBaseDeRedes();
  await base.query("insert into vault.secrets (name, secret) values ('meta_app_secret', $1)", [SECRETO]);
  await aplicar(base, MIGRACION);
  return base;
}

before(async () => {
  cofre = await cargarCofre();
  [db, deAntes] = [await crear(), await crear()];
  await aplicar(db, SOLTAR);
  recienPuesta = await foto(db);
  for (const siguiente of lasQueSiguen(SOLTAR)) await aplicar(db, siguiente);
});
after(async () => { await Promise.all([db?.close(), deAntes?.close()]); });

const filas = async <T = Fila>(sql: string, valores: unknown[] = [], base = db) => (await base.query<T>(sql, valores)).rows;
const canal = async (id: string, base = db) => (await filas("select * from public.canales_meta where id = $1", [id], base))[0]!;
/** Desde cuando la tiene la tienda, en milisegundos. */
const desdeCuando = async (id: string) => ((await canal(id)).conectada_at as Date | null)?.getTime() ?? null;
const delEquipo = (base: PGlite, tienda: string, red: RedDeMeta, cuenta: string, pagina_id = cuenta) => llamar<string>(base, "authenticated", ADMIN, "conectar_canal_meta", {
  p_negocio_id: tienda, p_plataforma: red, p_cuenta_id: cuenta, p_pagina_id: pagina_id, p_nombre_mostrado: "Fonda Lupe",
});
const conectar = (tienda: string, red: RedDeMeta, cuenta = pagina()) => pasosEn(db, cofre).conectar(tienda, red, cuenta).then((hecha) => ({ ...hecha, cuenta: cuenta.cuenta_id }));
const soltar = async (tienda: string, red: RedDeMeta, id: string) => assert.equal(await pasosEn(db, cofre).desconectar(tienda, red, id), true);

// --- Lo que manda Meta ---

let folio = 0;
const nuevoMid = () => `mid_prueba_${String(++folio).padStart(6, "0")}`;
/** Con la hora de Meta, que no siempre es la de llegada. Un poco adelante es «ahorita», sin depender del milisegundo. */
const AHORITA = 1000;
/** Lo que tarda en contestar una persona: antes de 15 segundos puede ser un saludo automatico, y no la deja leida (20261231004500). */
const LO_QUE_TARDA = 30_000;
const deLaClienta = (cuenta: string, que: Fila, hace = -AHORITA, contacto = CLIENTA) =>
  ({ sender: { id: contacto }, recipient: { id: cuenta }, timestamp: Date.now() - hace, ...que });
const deLaTienda = (cuenta: string, que: Fila, hace = -AHORITA) => ({ sender: { id: cuenta }, recipient: { id: CLIENTA }, timestamp: Date.now() - hace, ...que });
const dice = (text: string, mid = nuevoMid()) => ({ message: { mid, text } });
const borro = (mid: string) => ({ message: { mid, is_deleted: true } });

/** Un aviso con un solo evento, firmado. Contesta en que lo conto la base. */
async function recibir(red: RedDeMeta, cuenta: string, evento: Fila, base = db): Promise<string> {
  const { firma, cuerpo } = avisoDeMeta(SECRETO, red, cuenta, [evento], Date.now() + ++folio);
  const [fila] = await como<{ r: Fila }>(base, "anon", null, "select public.ingerir_webhook_meta($1, $2) as r", [firma, cuerpo]);
  const contados = Object.entries(fila!.r).filter(([, cuantos]) => cuantos);
  assert.equal(contados.length, 1, JSON.stringify(fila));
  return contados[0]![0];
}

/** Lo que la tienda tiene guardado, sin los identificadores ni las horas en que se escribio. */
async function guardado(tienda: string, base = db) {
  return {
    conversaciones: await filas(`select plataforma, contacto_id, ultimo_mensaje_texto, ultimo_mensaje_at, ultimo_entrante_at, no_leidos, entregado_hasta, leido_hasta
      from public.conversaciones_meta where negocio_id = $1 order by plataforma, contacto_id`, [tienda], base),
    mensajes: await filas(`select mid, direccion, tipo, texto, ediciones, estado, marca_tiempo
      from public.mensajes_meta where negocio_id = $1 order by mid`, [tienda], base),
  };
}
const textos = async (tienda: string) => (await guardado(tienda)).mensajes.map(({ texto }) => texto);

/**
 * Uno de cada cosa que Meta avisa de una cuenta. `mid`: un mensaje que ya llego. Lo que contesto va un rato despues de lo
 * que le escribieron: con la misma hora no se sabe quien fue el ultimo.
 */
const deTodo = (cuenta: string, mid: string, hace = -AHORITA): Array<[que: string, evento: Fila]> => [
  ["un mensaje", deLaClienta(cuenta, dice("¿Sigue disponible?"), hace)],
  ["un mensaje de alguien nuevo", deLaClienta(cuenta, dice("Buenas"), hace, OTRO_CLIENTE)],
  ["un boton", deLaClienta(cuenta, { postback: { mid: nuevoMid(), title: "Ver horarios" } }, hace)],
  ["una edicion", deLaClienta(cuenta, { message_edit: { mid, text: "Hola, buenas", num_edit: 1 } }, hace)],
  ["lo que contesto desde su telefono", deLaTienda(cuenta, { message: { mid: nuevoMid(), text: "Sí", is_echo: true } }, hace - LO_QUE_TARDA)],
  ["entregado", deLaClienta(cuenta, { delivery: { watermark: Date.now() } }, hace)],
  ["leido", deLaClienta(cuenta, { read: { watermark: Date.now() } }, hace)],
];

// --- Mientras la tiene, y cuando la suelta ---

for (const red of LAS_DOS) {
  test(`${red}: conectada guarda; soltada no guarda nada, y cuenta como una cuenta que nadie conecto`, async () => {
    const tienda = await nuevaTienda(db);
    const { canal: id, cuenta } = await conectar(tienda, red);
    const mid = nuevoMid();
    assert.equal(await recibir(red, cuenta, deLaClienta(cuenta, dice("Hola", mid))), "nuevos");
    assert.equal(await recibir(red, cuenta, deLaTienda(cuenta, { message: { mid: nuevoMid(), text: "Dime", is_echo: true } }, -LO_QUE_TARDA)), "ecos");
    const antes = await guardado(tienda);
    // Contestar desde el telefono la deja leida desde 20261231001100.
    assert.deepEqual([antes.conversaciones.length, antes.mensajes.length, antes.conversaciones[0]!.no_leidos], [1, 2, 0]);

    await soltar(tienda, red, id);
    const deNadie = idDeMeta();
    for (const [que, evento] of deTodo(cuenta, mid)) assert.equal(await recibir(red, cuenta, evento), "sin_canal", que);
    for (const [que, evento] of deTodo(deNadie, mid)) assert.equal(await recibir(red, deNadie, evento), "sin_canal", que);
    assert.deepEqual(await guardado(tienda), antes, "ni un mensaje, ni un visto, ni uno mas sin leer");
  });
}

test("vuelta a conectar guarda lo nuevo y no lo que paso mientras estuvo suelta", async () => {
  for (const red of LAS_DOS) {
    const tienda = await nuevaTienda(db);
    const suya = pagina();
    const { canal: id, cuenta } = await conectar(tienda, red, suya);
    await recibir(red, cuenta, deLaClienta(cuenta, dice("De antes")));
    await soltar(tienda, red, id);
    const mientras = Date.now();
    assert.equal((await conectar(tienda, red, suya)).canal, id, "es la misma conversacion de siempre");

    const antes = await guardado(tienda);
    for (const [que, evento] of deTodo(cuenta, nuevoMid(), 0)) {
      assert.equal(await recibir(red, cuenta, { ...evento, timestamp: mientras }), "sin_canal", que);
    }
    assert.deepEqual(await guardado(tienda), antes);
    assert.equal(await recibir(red, cuenta, deLaClienta(cuenta, dice("De ahora"))), "nuevos");
    assert.deepEqual((await textos(tienda)).sort(), ["De ahora", "De antes"]);
  }
});

test("la primera vez tampoco entra lo de antes, ni deja una conversacion vacia", async () => {
  const tienda = await nuevaTienda(db);
  const { cuenta } = await conectar(tienda, "instagram");
  for (const hace of [MINUTO, 3 * DIA]) {
    for (const [que, evento] of deTodo(cuenta, nuevoMid(), hace)) assert.equal(await recibir("instagram", cuenta, evento), "sin_canal", que);
  }
  assert.equal(await recibir("instagram", cuenta, deLaClienta(cuenta, borro(nuevoMid()), MINUTO)), "sin_canal", "algo borrado que nunca se guardo");
  assert.deepEqual(await guardado(tienda), { conversaciones: [], mensajes: [] });
  // Sin una hora que se entienda vale la de llegada, como siempre.
  const { timestamp: _, ...sinHora } = deLaClienta(cuenta, dice("Sin hora"));
  assert.equal(await recibir("instagram", cuenta, sinHora), "nuevos");
});

test("lo que la clienta borra se borra tambien aqui, este suelta la cuenta o sea de antes", async () => {
  const tienda = await nuevaTienda(db);
  const suya = pagina();
  const { canal: id, cuenta } = await conectar(tienda, "instagram", suya);
  const [uno, dos] = [nuevoMid(), nuevoMid()];
  await recibir("instagram", cuenta, deLaClienta(cuenta, dice("Mi direccion es Reforma 1", uno)));
  await recibir("instagram", cuenta, deLaClienta(cuenta, dice("Mi telefono es 222", dos)));
  await soltar(tienda, "instagram", id);
  assert.equal(await recibir("instagram", cuenta, deLaClienta(cuenta, borro(uno))), "eliminados");
  await conectar(tienda, "instagram", suya);
  assert.equal(await recibir("instagram", cuenta, deLaClienta(cuenta, borro(dos), DIA)), "eliminados");
  const { conversaciones: [conversacion], mensajes } = await guardado(tienda);
  assert.deepEqual(mensajes.map(({ tipo, texto }) => [tipo, texto]), [["deleted", null], ["deleted", null]]);
  assert.deepEqual([conversacion!.ultimo_mensaje_texto, conversacion!.no_leidos], ["[deleted]", 2], "no cuenta como un mensaje mas");

  await soltar(tienda, "instagram", id);
  assert.equal(await recibir("instagram", cuenta, deLaClienta(cuenta, borro(nuevoMid()))), "sin_canal", "lo que no estaba no deja rastro");
  assert.equal((await guardado(tienda)).mensajes.length, 2);
});

test("soltar una no calla a las otras: ni la otra red por la misma pagina, ni la de otra tienda", async () => {
  const [tienda, otra] = [await nuevaTienda(db), await nuevaTienda(db)];
  const suya = pagina();
  const instagram = idDeMeta();
  await delEquipo(db, tienda, "instagram", instagram, suya.cuenta_id);
  const { canal: id, cuenta } = await conectar(tienda, "messenger", suya);
  const { cuenta: deOtra } = await conectar(otra, "messenger");
  await soltar(tienda, "messenger", id);
  assert.equal(await recibir("messenger", cuenta, deLaClienta(cuenta, dice("Por Messenger"))), "sin_canal");
  assert.equal(await recibir("instagram", instagram, deLaClienta(instagram, dice("Por Instagram"))), "nuevos");
  assert.equal(await recibir("messenger", deOtra, deLaClienta(deOtra, dice("A la otra"))), "nuevos");
  assert.deepEqual([await textos(tienda), await textos(otra)], [["Por Instagram"], ["A la otra"]]);
});

// --- Desde cuando la tiene ---

test("la fecha se pone al conectarla y no se mueve mientras no la suelte", async () => {
  const tienda = await nuevaTienda(db);
  const suya = pagina();
  const antes = Date.now();
  const { canal: id, cuenta, llave } = await conectar(tienda, "messenger", suya);
  const primera = (await desdeCuando(id))!;
  assert.ok(primera >= antes && primera <= Date.now(), String(primera));
  // Conectada desde hace una hora: el estado cambia, y la fecha no.
  await filas("update public.canales_meta set conectada_at = now() - interval '1 hour', conexion_at = now() - interval '1 hour' where id = $1", [id]);
  const haceUnaHora = await desdeCuando(id);
  const pasos = pasosEn(db, cofre);
  for (const conexion of ["bien", "falta_permiso", "mensajes_apagados", "reconectar"]) {
    assert.equal(await pasos.anotar(llave.id, conexion), true);
    assert.equal(await desdeCuando(id), haceUnaHora, conexion);
  }
  assert.ok(((await canal(id)).conexion_at as Date).getTime() > haceUnaHora!);

  // Se cayo y la vuelve a conectar sin haberla soltado: lo que Meta entregue tarde es suyo.
  await conectar(tienda, "messenger", suya);
  assert.equal(await desdeCuando(id), haceUnaHora);
  assert.equal(await recibir("messenger", cuenta, deLaClienta(cuenta, dice("De hace media hora"), 30 * MINUTO)), "nuevos");

  await soltar(tienda, "messenger", id);
  assert.equal(await desdeCuando(id), haceUnaHora, "soltarla no la mueve");
  await conectar(tienda, "messenger", suya);
  assert.ok((await desdeCuando(id))! >= primera, "y volver a conectarla si");
  assert.equal(await recibir("messenger", cuenta, deLaClienta(cuenta, dice("De hace media hora tambien"), 30 * MINUTO)), "sin_canal");
});

test("lo que conecto el equipo no lleva fecha, tampoco si despues la tienda pone su llave", async () => {
  const tienda = await nuevaTienda(db);
  const suya = pagina();
  const id = await delEquipo(db, tienda, "messenger", suya.cuenta_id);
  for (const p_activo of [false, true]) await llamar(db, "authenticated", ADMIN, "cambiar_estado_canal_meta", { p_canal_id: id, p_activo });
  assert.equal(await desdeCuando(id), null);
  assert.equal((await conectar(tienda, "messenger", suya)).canal, id);
  assert.deepEqual([(await canal(id)).origen, await desdeCuando(id)], ["vendedor", null]);
  assert.equal(await recibir("messenger", suya.cuenta_id, deLaClienta(suya.cuenta_id, dice("De ayer"), DIA)), "nuevos", "sus mensajes ya llegaban aqui");
});

test("las cuentas del equipo reciben igual que antes de esta migracion", async () => {
  /** Lo mismo en cada base: contesta como conto cada aviso y lo que quedo guardado. */
  const enLaBase = async (base: PGlite, mids: { hola: string; borrado: string }, eventos: Array<[red: RedDeMeta, cuenta: string, evento: Fila]>, cuentas: Record<RedDeMeta, string>) => {
    const tienda = await nuevaTienda(base, { piloto: false });
    const ids = [await delEquipo(base, tienda, "messenger", cuentas.messenger), await delEquipo(base, tienda, "instagram", cuentas.instagram, cuentas.messenger)];
    await llamar(base, "authenticated", ADMIN, "cambiar_estado_canal_meta", { p_canal_id: ids[1]!, p_activo: false });
    const contados: string[] = [];
    for (const [red, cuenta, evento] of eventos) contados.push(await recibir(red, cuenta, evento, base));
    return { contados, ...(await guardado(tienda, base)) };
  };
  const cuentas = { messenger: idDeMeta(), instagram: idDeMeta() };
  const mids = { hola: nuevoMid(), borrado: nuevoMid() };
  const eventos = LAS_DOS.flatMap((red) => [-AHORITA, MINUTO, 3 * DIA].flatMap((hace): Array<[RedDeMeta, string, Fila]> => {
    const [cuenta, sufijo] = [cuentas[red], `${red}_${Math.abs(hace)}`];
    return [
      [red, cuenta, deLaClienta(cuenta, dice("Hola", `${mids.hola}_${sufijo}`), hace)],
      [red, cuenta, deLaClienta(cuenta, dice("Mi direccion", `${mids.borrado}_${sufijo}`), hace)],
      ...deTodo(cuenta, `${mids.hola}_${sufijo}`, hace).map(([, evento]): [RedDeMeta, string, Fila] => [red, cuenta, evento]),
      [red, cuenta, deLaClienta(cuenta, borro(`${mids.borrado}_${sufijo}`), hace)],
    ];
  }));
  const [ahora, antes] = [await enLaBase(db, mids, eventos, cuentas), await enLaBase(deAntes, mids, eventos, cuentas)];
  // Lo unico que cambio despues, y a proposito (20261231001100): contestar desde el telefono deja leido lo que le habian escrito
  // hasta ahi, que son los 4 de la primera vuelta. Los de las otras dos llegan tarde, y siguen sin leer.
  assert.deepEqual(antes.conversaciones.map(({ no_leidos }) => no_leidos), [12, 3, 12, 3]);
  assert.deepEqual(ahora, { ...antes, conversaciones: antes.conversaciones.map((una) => (una.contacto_id === CLIENTA ? { ...una, no_leidos: 8 } : una)) });
  assert.deepEqual([...new Set(ahora.contados)].sort(), ["ecos", "editados", "eliminados", "estados", "nuevos"], "todo entro");
});

// --- Aplicarla y quitarla ---

/** Sin la columna nueva: lo unico que se agrega. */
const sinLaColumna = ({ columnas, ...resto }: Awaited<ReturnType<typeof foto>>) =>
  ({ ...resto, columnas: columnas.filter((linea) => !linea.includes("conectada_at")) });
const sinLedger = <T extends { ledger: string[] }>({ ledger: _, ...resto }: T) => resto;

test("cambia dos funciones por dentro y agrega una columna: nada mas, ni un permiso", async () => {
  const [ahora, antes] = [recienPuesta, await foto(deAntes)];
  assert.deepEqual(ahora.columnas.filter((linea) => !antes.columnas.includes(linea)), ["public canales_meta conectada_at timestamp with time zone YES"]);
  const cuerpos = (lista: typeof ahora.funciones) => new Map(lista.map(({ firma, cuerpo }) => [firma, cuerpo]));
  const [nuevos, viejos] = [cuerpos(ahora.funciones), cuerpos(antes.funciones)];
  assert.deepEqual([...nuevos.keys()].filter((firma) => nuevos.get(firma) !== viejos.get(firma)).sort(), [INGERIR, TERMINAR].sort());
  const sinCuerpo = (lista: typeof ahora.funciones) => lista.map(({ cuerpo: _, ...resto }) => resto);
  assert.deepEqual(sinCuerpo(ahora.funciones), sinCuerpo(antes.funciones), "mismos permisos, search_path y dueño");
  const { funciones: _f, ...forma } = sinLedger(sinLaColumna(ahora));
  const { funciones: _g, ...formaDeAntes } = sinLedger(antes);
  assert.deepEqual(forma, formaDeAntes);
});

test("el texto no lleva ninguna orden de borrar", async () => {
  assert.doesNotMatch(await leerDelRepo(SOLTAR), /\b(?:delete|drop|truncate)\b/i);
});

test("se puede aplicar otra vez, ya con cuentas conectadas y soltadas", async () => {
  const base = await crear();
  try {
    await aplicar(base, SOLTAR);
    const [tienda, pasos] = [await nuevaTienda(base), pasosEn(base, cofre)];
    const { canal: id } = await pasos.conectar(tienda, "messenger", pagina());
    assert.equal(await pasos.desconectar(tienda, "messenger", id), true);
    const todo = async () => ({ ...(await foto(base)), canales: await filas("select * from public.canales_meta order by id", [], base) });
    const primera = await todo();
    await aplicar(base, SOLTAR);
    assert.deepEqual(await todo(), primera);
  } finally {
    await base.close();
  }
});

test("si alguna de las dos no es la que se reviso, o falta, no se aplica nada", async () => {
  const base = await crearBaseDeRedes();
  try {
    await rechaza(aplicar(base, SOLTAR), "P0001", /terminar_conexion_de_red/);
    await aplicar(base, MIGRACION);
    for (const firma of [INGERIR, TERMINAR]) {
      const [{ def }] = (await filas<{ def: string }>("select pg_get_functiondef($1::regprocedure) as def", [firma], base)) as [{ def: string }];
      await base.exec(def.replace(/\nBEGIN\n/, "\nBEGIN\n  -- Otra cosa.\n"));
      const antes = await foto(base);
      const error = await rechaza(aplicar(base, SOLTAR), "P0001");
      assert.ok(error.message.includes(firma.slice(0, firma.indexOf("("))), error.message);
      assert.deepEqual(await foto(base), antes, "ni la columna");
      await base.exec(def);
    }
    await aplicar(base, SOLTAR);
  } finally {
    await base.close();
  }
});

test("la reversion devuelve las dos funciones, se puede repetir, y la migracion vuelve a entrar", async () => {
  const base = await crear();
  const enBase = pasosEn(base, cofre);
  try {
    const antes = await foto(base);
    await aplicar(base, SOLTAR);
    const tienda = await nuevaTienda(base);
    const suya = pagina();
    const { canal: id } = await enBase.conectar(tienda, "messenger", suya);
    const fila = await canal(id, base);
    assert.ok(fila.conectada_at);
    for (let vez = 0; vez < 2; vez++) {
      await revertir(base, REVERSION_DE_SOLTAR);
      assert.deepEqual(sinLaColumna(await foto(base)), antes);
      assert.deepEqual(await canal(id, base), fila, "las fechas se quedan: si se vuelve a aplicar siguen valiendo");
    }
    assert.equal(await recibir("messenger", suya.cuenta_id, deLaClienta(suya.cuenta_id, dice("De ayer"), DIA), base), "nuevos");
    await aplicar(base, SOLTAR);
    assert.equal(await recibir("messenger", suya.cuenta_id, deLaClienta(suya.cuenta_id, dice("De antier"), 2 * DIA), base), "sin_canal");
  } finally {
    await base.close();
  }
});

test("para quitar tambien la de las conexiones, esta va primero; al final no queda nada de ninguna", async () => {
  const base = await crearBaseDeRedes();
  try {
    const sinNinguna = await foto(base);
    for (const migracion of [MIGRACION, SOLTAR]) await aplicar(base, migracion);
    const conLasDos = await foto(base);
    await rechaza(revertir(base, REVERSION), "P0001", /20261228001000/);
    assert.deepEqual(await foto(base), conLasDos);
    for (const reversion of [REVERSION_DE_SOLTAR, REVERSION]) await revertir(base, reversion);
    assert.deepEqual(await foto(base), sinNinguna);
  } finally {
    await base.close();
  }
});
