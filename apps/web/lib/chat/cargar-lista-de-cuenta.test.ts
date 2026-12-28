/**
 * La lista de una cuenta dormida para la bandeja (cargar-lista-de-cuenta.ts),
 * con supabase-js de verdad sobre un PostgREST falso y un llavero falso. Nada
 * sale a la red.
 *
 * En el telefono, el `token` que el cargador pide a mano y el callback
 * `accessToken` del cliente de la cuenta (puertos.ts) son el MISMO llavero. El
 * falso lo imita: el cliente lee el token vigente, y un `rechazado` igual al
 * vigente lo renueva. El PostgREST falso decide por el token que le llega.
 *
 * Verificado en @supabase/postgrest-js 2.99.3: con throwOnError, que
 * lista-core.ts usa, lo que lanza el callback `accessToken` dentro del fetch
 * llega tal cual al cargador; no se vuelve un error con status 0. Un 401 llega
 * como PostgrestError con su `code`. Las pruebas fijan ese comportamiento.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createClient, PostgrestError } from "@supabase/supabase-js";
import { RETRASOS_REINTENTO_MS, SesionDeCuentaNoDisponible } from "@/lib/cuentas/llavero";
import type { Database } from "@/types/database.types";
import { cargarReal, sentryEspia } from "../pruebas/cargar-real";
import { cargarListaDeCuenta, type EstadoLista } from "./cargar-lista-de-cuenta";

const B = "00000000-0000-4000-8000-00000000000b"; // la cuenta dormida
const OTRA = "00000000-0000-4000-8000-00000000000c"; // la otra persona de cada chat
const CHAT_VISIBLE = "10000000-0000-4000-8000-000000000001";
const CHAT_OCULTO = "10000000-0000-4000-8000-000000000002";
/** Con forma de JWT y sinteticos: el 1 es el que PostgREST rechaza; el 2, el renovado. */
const TOKEN_1 = "cabecera-sintetica.carga-de-b.firma-uno";
const TOKEN_2 = "cabecera-sintetica.carga-de-b.firma-dos";

// --- dobles ---------------------------------------------------------------

/** Lo que contesta el PostgREST falso: una respuesta, o un error que lanza el fetch. */
type Contestacion = Response | Error;

interface Peticion {
  url: URL;
  autorizacion: string | null;
  cuerpo: unknown;
}

/**
 * Un llavero falso con estado, como el de verdad. `falla`: lanza toda llamada,
 * la del cargador y la del cliente. `fallaAlRenovar`: solo la que renueva.
 * `fallaDelCliente`: solo el callback del cliente, a mitad de la consulta.
 */
function llaveroFalso(bitacora: string[]) {
  const estado = {
    vigente: TOKEN_1,
    renovados: [TOKEN_2],
    falla: null as Error | null,
    fallaAlRenovar: null as Error | null,
    fallaDelCliente: null as Error | null,
  };
  const llamadas: Array<{ userId: string; rechazado: string | undefined }> = [];
  async function token(userId: string, rechazado?: string): Promise<string> {
    llamadas.push({ userId, rechazado });
    bitacora.push(rechazado === undefined ? "token" : "token rechazado");
    if (estado.falla) throw estado.falla;
    if (rechazado !== undefined && rechazado === estado.vigente) {
      if (estado.fallaAlRenovar) throw estado.fallaAlRenovar;
      const renovado = estado.renovados.shift();
      if (renovado === undefined) throw new Error("una renovacion de mas");
      estado.vigente = renovado;
    }
    return estado.vigente;
  }
  /** El callback `accessToken` del cliente de la cuenta: el mismo llavero, sin anotar. */
  async function delCliente(): Promise<string> {
    const falla = estado.falla ?? estado.fallaDelCliente;
    if (falla) throw falla;
    return estado.vigente;
  }
  return { estado, llamadas, token, delCliente };
}

function clienteFalso(delCliente: () => Promise<string>, responder: (autorizacion: string | null, url: URL) => Contestacion, bitacora: string[]) {
  const peticiones: Peticion[] = [];
  const supabase = createClient<Database>("https://sintetico.supabase.invalid", "anon-sintetica", {
    accessToken: delCliente,
    global: {
      fetch: async (entrada, init) => {
        const url = new URL(entrada instanceof Request ? entrada.url : entrada);
        const autorizacion = new Headers(init?.headers).get("authorization");
        peticiones.push({ url, autorizacion, cuerpo: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
        bitacora.push("consulta");
        const contestacion = responder(autorizacion, url);
        if (contestacion instanceof Error) throw contestacion;
        return contestacion;
      },
    },
  });
  return { supabase, peticiones };
}

/**
 * El cliente se crea antes de poner las fallas: supabase-js llama al callback
 * al construirse (el token inicial de Realtime) y una falla ahi solo seria
 * ruido en la consola.
 */
function escenario(responder: (autorizacion: string | null, url: URL) => Contestacion, leidos?: number, carga = cargarListaDeCuenta) {
  const bitacora: string[] = [];
  const llavero = llaveroFalso(bitacora);
  const cliente = clienteFalso(llavero.delCliente, responder, bitacora);
  const reportados: unknown[] = [];
  const cargar = (intento = 0): Promise<EstadoLista> =>
    carga(B, {
      supabase: cliente.supabase,
      token: llavero.token,
      intento,
      leidos,
      reportar: (error) => reportados.push(error),
    });
  return { bitacora, llavero, cliente, reportados, cargar };
}

function fila(id: string, ocultoParaB: boolean) {
  return {
    id,
    updated_at: "2026-12-01T00:00:00Z",
    no_leidos_comprador: 2,
    no_leidos_vendedor: 0,
    oculto_para_comprador: ocultoParaB,
    oculto_para_vendedor: false,
    comprador: { id: B, nombre: "Tacos Lupe", foto: null, es_vendedor: true, seller_type: null, nombre_negocio: null },
    vendedor: { id: OTRA, nombre: "Ana", foto: null, es_vendedor: false, seller_type: null, nombre_negocio: null },
    ultimo_producto: null,
    deleted_at_comprador: null,
    deleted_at_vendedor: null,
    messages: [],
  };
}

const filas = (): Response => Response.json([fila(CHAT_VISIBLE, false), fila(CHAT_OCULTO, true)]);
const rechazo = (code: string): Response =>
  Response.json({ code, details: null, hint: null, message: "JWT expired" }, { status: 401 });
const caida = (): Response =>
  Response.json({ code: "XX000", details: null, hint: null, message: "fallo sintetico" }, { status: 500 });
const pasarela = (): Response =>
  new Response("<html><body>502 sintetico</body></html>", { status: 502, headers: { "content-type": "text/html" } });

const idsDe = (resultado: EstadoLista): string[] | string =>
  resultado.estado === "ok" ? resultado.chats.map((chat) => chat.id) : resultado.estado;
const esperaDe = (resultado: EstadoLista): number | string =>
  resultado.estado === "reintentando" ? resultado.dentroDeMs : resultado.estado;

// --- la tabla del brief ------------------------------------------------------

test("vencida", async () => {
  const { llavero, cliente, reportados, cargar } = escenario(filas);
  llavero.estado.falla = new SesionDeCuentaNoDisponible("vencida");

  assert.deepEqual(await cargar(), { estado: "vencida" });
  assert.deepEqual(llavero.llamadas, [{ userId: B, rechazado: undefined }]);
  // Sin token no sale nada a PostgREST: nunca una consulta anonima.
  assert.deepEqual(cliente.peticiones, []);
  assert.deepEqual(reportados, []);
});

test("fuera sin aviso", async () => {
  for (const estado of ["fuera", "activa"] as const) {
    const { llavero, cliente, reportados, cargar } = escenario(filas);
    llavero.estado.falla = new SesionDeCuentaNoDisponible(estado);

    assert.deepEqual(await cargar(), { estado: "fuera" }, estado);
    assert.deepEqual(cliente.peticiones, [], estado);
    assert.deepEqual(reportados, [], estado);
  }
});

test("401 de PostgREST: refresca con rechazado y reintenta una vez", async () => {
  for (const code of ["PGRST301", "PGRST303"]) {
    // El PostgREST falso solo acepta el token renovado.
    const { bitacora, llavero, cliente, reportados, cargar } = escenario((autorizacion) =>
      autorizacion === `Bearer ${TOKEN_2}` ? filas() : rechazo(code),
    );

    const resultado = await cargar();

    assert.deepEqual(idsDe(resultado), [CHAT_VISIBLE], code);
    assert.deepEqual(bitacora, ["token", "consulta", "token rechazado", "consulta"], code);
    assert.deepEqual(llavero.llamadas, [{ userId: B, rechazado: undefined }, { userId: B, rechazado: TOKEN_1 }], code);
    assert.deepEqual(cliente.peticiones.map(({ autorizacion }) => autorizacion), [`Bearer ${TOKEN_1}`, `Bearer ${TOKEN_2}`], code);
    assert.deepEqual(reportados, [], code);
  }
});

test("otro error: reintentando a los 30 s, 1, 2 y 5 min", async () => {
  assert.deepEqual(RETRASOS_REINTENTO_MS, [30_000, 60_000, 120_000, 300_000]);
  const esperas: Array<number | string> = [];
  for (const intento of [0, 1, 2, 3, 4, 12]) {
    const { bitacora, reportados, cargar } = escenario(caida);
    esperas.push(esperaDe(await cargar(intento)));
    // Un error que no es de sesion no renueva el token.
    assert.deepEqual(bitacora, ["token", "consulta"], `intento ${intento}`);
    // Sentry `warning` sin tokens: solo el PostgrestError, con su codigo.
    const [reportado, ...demas] = reportados;
    assert.deepEqual(demas, [], `intento ${intento}`);
    assert.ok(reportado instanceof PostgrestError, `intento ${intento}`);
    assert.equal(reportado.code, "XX000");
  }
  assert.deepEqual(esperas, [30_000, 60_000, 120_000, 300_000, 300_000, 300_000]);
});

test("ok", async () => {
  const { bitacora, llavero, cliente, reportados, cargar } = escenario(filas);

  const resultado = await cargar();

  // Las filas que B no oculto, ya filtradas por listaDeChats.
  assert.deepEqual(idsDe(resultado), [CHAT_VISIBLE]);
  // Primero el token a mano, despues la consulta, que sale con ese mismo token.
  assert.deepEqual(bitacora, ["token", "consulta"]);
  assert.deepEqual(llavero.llamadas, [{ userId: B, rechazado: undefined }]);
  const [peticion] = cliente.peticiones;
  assert.equal(cliente.peticiones.length, 1);
  assert.equal(peticion!.autorizacion, `Bearer ${TOKEN_1}`);
  assert.equal(peticion!.url.pathname, "/rest/v1/chats");
  assert.equal(peticion!.url.searchParams.get("or"), `(comprador_id.eq.${B},vendedor_id.eq.${B})`);
  // El token viaja solo en Authorization.
  assert.equal(peticion!.url.href.includes(TOKEN_1), false);
  assert.deepEqual(reportados, []);
});

// --- por paginas -------------------------------------------------------------

const CORTE = { fecha: "2026-12-01T00:00:00+00:00", id: CHAT_VISIBLE, desde: "2026-12-02T00:00:00+00:00" };

test("con cuantos leidos se quieren, trae solo el principio y dice desde donde sigue", async () => {
  const { bitacora, cliente, cargar } = escenario(() => Response.json({ de: B, chats: [fila(CHAT_VISIBLE, false)], siguiente: CORTE }), 60);

  const resultado = await cargar();

  assert.ok(resultado.estado === "ok");
  assert.deepEqual([idsDe(resultado), resultado.siguiente], [[CHAT_VISIBLE], CORTE]);
  assert.deepEqual(cliente.peticiones.map(({ url, cuerpo }) => [url.pathname, cuerpo]), [["/rest/v1/rpc/mis_chats", { p_limite: 60 }]]);
  assert.deepEqual(bitacora, ["token", "consulta"]);
});

test("si la base todavia no tiene la funcion, trae la lista entera sin avisar ni esperar", async () => {
  const { reportados, cargar } = escenario((_, url) => url.pathname.includes("/rpc/")
    ? Response.json({ code: "PGRST202", details: null, hint: null, message: "sintetico" }, { status: 404 }) : filas(), 30);

  const resultado = await cargar();

  assert.ok(resultado.estado === "ok");
  assert.deepEqual([idsDe(resultado), resultado.siguiente, reportados], [[CHAT_VISIBLE], null, []]);
});

// --- las etiquetas de sus clientes ------------------------------------------

const FICHAS = "NEXT_PUBLIC_VICINO_FICHAS_DE_CLIENTE";

/** El cargador con el interruptor de las etiquetas en ese valor. */
async function conFichas(valor: "1" | undefined, contexto: { after(hacer: () => void): void }) {
  const antes = process.env[FICHAS];
  const poner = (v: string | undefined) => { if (v === undefined) delete process.env[FICHAS]; else process.env[FICHAS] = v; };
  poner(valor);
  contexto.after(() => poner(antes));
  const sentry = sentryEspia();
  const real = await cargarReal<{ cargarListaDeCuenta: typeof cargarListaDeCuenta }>("lib/chat/cargar-lista-de-cuenta.ts", {
    stubs: { "@sentry/nextjs": { ...sentry, getClient: () => ({}) } },
  });
  return { carga: real.cargarListaDeCuenta, sentry };
}

/** El chat donde B vende y OTRA compra. */
const venta = () => {
  const compra = fila(CHAT_VISIBLE, false);
  return { ...compra, comprador: compra.vendedor, vendedor: compra.comprador };
};
const deLasFichas = (url: URL) => url.pathname === "/rest/v1/fichas_de_cliente";
const suFicha = (): Response => Response.json([{ cliente_id: OTRA, etiquetas: ["Mayoreo"], recordar_el: null, recordar_que: null }]);
const etiquetasDe = (resultado: EstadoLista) => (resultado.estado === "ok" ? resultado.chats.map((chat) => chat.etiquetas) : resultado.estado);

test("con las etiquetas encendidas, cada chat trae las que esa cuenta le puso a su cliente, pedidas con su sesion", async (t) => {
  const { carga } = await conFichas("1", t);
  const { cliente, reportados, cargar } = escenario((_, url) => (deLasFichas(url) ? suFicha() : Response.json([venta()])), undefined, carga);

  assert.deepEqual(etiquetasDe(await cargar()), [["Mayoreo"]]);
  const pedida = cliente.peticiones.find(({ url }) => deLasFichas(url));
  assert.deepEqual([pedida!.url.searchParams.get("user_id"), pedida!.autorizacion], [`eq.${B}`, `Bearer ${TOKEN_1}`]);
  assert.deepEqual(reportados, []);
});

test("si las etiquetas no llegan, la lista sale sin ellas y el fallo se reporta", async (t) => {
  const { carga, sentry } = await conFichas("1", t);
  const { cargar } = escenario((_, url) => (deLasFichas(url) ? caida() : Response.json([venta()])), undefined, carga);

  const resultado = await cargar();
  assert.deepEqual([idsDe(resultado), etiquetasDe(resultado)], [[CHAT_VISIBLE], [undefined]]);
  assert.equal(sentry.captureException.llamadas.length, 1);
});

test("no se piden a quien solo compra, ni con el interruptor apagado", async (t) => {
  for (const [valor, chat] of [["1", fila(CHAT_VISIBLE, false)], [undefined, venta()]] as const) {
    const { carga } = await conFichas(valor, t);
    const { cliente, cargar } = escenario(() => Response.json([chat]), undefined, carga);
    assert.deepEqual(idsDe(await cargar()), [CHAT_VISIBLE]);
    assert.equal(cliente.peticiones.some(({ url }) => deLasFichas(url)), false);
  }
});

// --- los bordes que fijan los fallos de la dispatch ------------------------

test("un segundo 401 tras renovar: reintentando, sin otra renovacion", async () => {
  const { bitacora, llavero, reportados, cargar } = escenario(() => rechazo("PGRST303"));

  assert.deepEqual(await cargar(1), { estado: "reintentando", dentroDeMs: 60_000 });
  assert.deepEqual(bitacora, ["token", "consulta", "token rechazado", "consulta"]);
  assert.deepEqual(llavero.llamadas, [{ userId: B, rechazado: undefined }, { userId: B, rechazado: TOKEN_1 }]);
  // Un token recien renovado que PostgREST rechaza no es lo normal: se avisa.
  const [reportado, ...demas] = reportados;
  assert.deepEqual(demas, []);
  assert.ok(reportado instanceof PostgrestError);
  assert.equal(reportado.code, "PGRST303");
});

test("la renovacion tras el 401 da vencida: vencida, sin otra consulta", async () => {
  const { bitacora, llavero, reportados, cargar } = escenario(() => rechazo("PGRST303"));
  llavero.estado.fallaAlRenovar = new SesionDeCuentaNoDisponible("vencida");

  assert.deepEqual(await cargar(), { estado: "vencida" });
  assert.deepEqual(bitacora, ["token", "consulta", "token rechazado"]);
  assert.deepEqual(reportados, []);
});

test("sin red, llavero sin_red o en_cambio y una pasarela caida: reintentando y sin reporte", async () => {
  const red = escenario(() => new TypeError("Failed to fetch"));
  assert.deepEqual(await red.cargar(), { estado: "reintentando", dentroDeMs: 30_000 });
  assert.deepEqual(red.bitacora, ["token", "consulta"]);
  assert.deepEqual(red.reportados, []);

  for (const estado of ["sin_red", "en_cambio"] as const) {
    const caso = escenario(filas);
    caso.llavero.estado.falla = new SesionDeCuentaNoDisponible(estado);
    assert.deepEqual(await caso.cargar(2), { estado: "reintentando", dentroDeMs: 120_000 }, estado);
    assert.deepEqual(caso.cliente.peticiones, [], estado);
    assert.deepEqual(caso.reportados, [], estado);
  }

  // Un 502 de la pasarela no es un error de PostgREST: sin codigo, sin reporte.
  const pasarelaCaida = escenario(pasarela);
  assert.deepEqual(await pasarelaCaida.cargar(), { estado: "reintentando", dentroDeMs: 30_000 });
  assert.deepEqual(pasarelaCaida.reportados, []);
});

test("el llavero falla a mitad de la consulta: llega tal cual y se clasifica igual", async () => {
  const casos = [
    { estado: "vencida", esperado: { estado: "vencida" } },
    { estado: "fuera", esperado: { estado: "fuera" } },
    { estado: "activa", esperado: { estado: "fuera" } },
    { estado: "sin_red", esperado: { estado: "reintentando", dentroDeMs: 30_000 } },
    { estado: "en_cambio", esperado: { estado: "reintentando", dentroDeMs: 30_000 } },
  ] as const;
  for (const { estado, esperado } of casos) {
    const { bitacora, llavero, cliente, reportados, cargar } = escenario(filas);
    llavero.estado.fallaDelCliente = new SesionDeCuentaNoDisponible(estado);

    assert.deepEqual(await cargar(), esperado, estado);
    // El token a mano salio bien; el del cliente lanzo antes de llegar al fetch.
    assert.deepEqual(bitacora, ["token"], estado);
    assert.deepEqual(cliente.peticiones, [], estado);
    assert.deepEqual(reportados, [], estado);
  }
});
