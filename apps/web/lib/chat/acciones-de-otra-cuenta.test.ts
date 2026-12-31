/**
 * El adaptador con el que el chat de una cuenta dormida lee, manda y oculta
 * como esa cuenta (acciones-de-otra-cuenta.ts), con un fetch y un llavero
 * falsos. Nada sale a la red.
 *
 * Las respuestas falsas son las que da POST /api/chat/como (tarea 9), que
 * scripts/test-chat-como-server.ts fija del lado del servidor:
 *   enviar 200 { ok: true, datos: { id } } · ocultar 200 { ok: true }
 *   leer 200/400/404/503 { ok } · 401 sesion · 400 datos · 422 { error }
 *   429 limite · 403 origen · 503 auth o servicio · 404 con el interruptor apagado.
 */
import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import test from "node:test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Ratelimit } from "@upstash/ratelimit";
import type { ChatAttachment } from "@vicino/shared";
import { SesionDeCuentaNoDisponible, type EstadoNoDisponible } from "@/lib/cuentas/llavero";
import { enforce } from "@/lib/rate-limit";
import type { Database } from "@/types/database.types";
import { accionesDeOtraCuenta, type AccionesDeOtraCuenta } from "./acciones-de-otra-cuenta";
import { CUENTA_YA_NO_ESTA, sesionVencida } from "./textos-de-cuenta";

const B = "00000000-0000-4000-8000-00000000000b"; // la cuenta dormida
const OTRA = "00000000-0000-4000-8000-00000000000c"; // la otra persona del chat
const CHAT = "10000000-0000-4000-8000-000000000001";
const PRODUCTO = "20000000-0000-4000-8000-000000000001";
const MENSAJE = "30000000-0000-4000-8000-000000000001";
const RESPONDIDO = "30000000-0000-4000-8000-000000000002";
const CURSOR = "2026-12-01T00:00:00Z";
const NOMBRE = "Tacos Lupe";
/**
 * Con forma de JWT y sinteticos. El 1 es el que el servidor rechaza; el 2, el
 * renovado. Con poca entropia a proposito: el gitleaks de CI no los confunde
 * con una clave de verdad.
 */
const TOKEN_1 = "cabecera-sintetica.carga-de-b.firma-uno";
const TOKEN_2 = "cabecera-sintetica.carga-de-b.firma-dos";
const RUTA = "/api/chat/como";
const NO_SE_PUDO_ENVIAR = "No se pudo enviar. Intenta de nuevo.";
const NO_SE_PUDO_OCULTAR = "No se pudo ocultar el chat. Intenta de nuevo.";

// --- dobles ---------------------------------------------------------------

interface Peticion {
  url: string;
  init: RequestInit;
}

/** Lo que contesta la red falsa: una respuesta, o un error que lanza el fetch. */
type Contestacion = Response | Error;

/** fetch falso: anota cada peticion y contesta en orden. */
function redFalsa(contestaciones: readonly Contestacion[]) {
  const pendientes = [...contestaciones];
  const peticiones: Peticion[] = [];
  const fetchFalso: typeof fetch = async (entrada, init) => {
    peticiones.push({ url: String(entrada), init: init ?? {} });
    const siguiente = pendientes.shift();
    if (siguiente === undefined) throw new Error("una peticion de mas a la red");
    if (siguiente instanceof Error) throw siguiente;
    return siguiente;
  };
  return { fetchFalso, peticiones };
}

/** El llavero falso: anota con que se le pidio cada token y contesta en orden un token o un error. */
function llaveroFalso(contestaciones: ReadonlyArray<string | Error>) {
  const pendientes = [...contestaciones];
  const llamadas: Array<{ userId: string; rechazado: string | undefined }> = [];
  const token = async (userId: string, rechazado?: string): Promise<string> => {
    llamadas.push({ userId, rechazado });
    const siguiente = pendientes.shift();
    if (siguiente === undefined) throw new Error("un token de mas");
    if (siguiente instanceof Error) throw siguiente;
    return siguiente;
  };
  return { token, llamadas };
}

/** supabase-js de verdad sobre un PostgREST falso que anota cada peticion. */
function clienteFalso(responder: (url: URL) => Response) {
  const peticiones: URL[] = [];
  const supabase: SupabaseClient<Database> = createClient<Database>("https://sintetico.supabase.invalid", "anon-sintetica", {
    accessToken: async () => "token-del-cliente-de-la-cuenta",
    global: {
      fetch: async (entrada) => {
        const url = new URL(entrada instanceof Request ? entrada.url : String(entrada));
        peticiones.push(url);
        return responder(url);
      },
    },
  });
  return { supabase, peticiones };
}

function escenario(opciones: { tokens?: ReadonlyArray<string | Error>; respuestas?: readonly Contestacion[] } = {}) {
  const llavero = llaveroFalso(opciones.tokens ?? [TOKEN_1, TOKEN_2]);
  const red = redFalsa(opciones.respuestas ?? []);
  // enviar, leer y ocultar van por la ruta: el cliente de la cuenta no se toca.
  const cliente = clienteFalso(() => Response.json({ message: "no se usa" }, { status: 500 }));
  const acciones = accionesDeOtraCuenta({
    userId: B,
    nombre: NOMBRE,
    token: llavero.token,
    supabase: cliente.supabase,
    fetch: red.fetchFalso,
  });
  return { acciones, llavero, red, cliente };
}

const json = (status: number, cuerpo: unknown): Response => Response.json(cuerpo, { status });
const enviado = (): Response => json(200, { ok: true, datos: { id: MENSAJE } });
const hecho = (): Response => json(200, { ok: true });
const sesion = (): Response => json(401, { error: "sesion" });
const html = (status: number): Response =>
  new Response("<html><body>sintetico</body></html>", { status, headers: { "content-type": "text/html" } });

const autorizaciones = (peticiones: readonly Peticion[]): Array<string | null> =>
  peticiones.map(({ init }) => new Headers(init.headers).get("authorization"));

// --- cada accion, para las pruebas que las recorren todas ---------------------

type NombreAccion = "enviar" | "leer" | "ocultar";

interface Caso {
  llamar(acciones: AccionesDeOtraCuenta): Promise<unknown>;
  /** Lo que contesta la ruta cuando sale bien. */
  exito(): Response;
  /** Lo que devuelve entonces el adaptador. */
  resultado: unknown;
}

const CASOS: Readonly<Record<NombreAccion, Caso>> = {
  enviar: { llamar: (a) => a.enviar(CHAT, "hola", []), exito: enviado, resultado: { success: true, data: { id: MENSAJE } } },
  leer: { llamar: (a) => a.leer(CHAT), exito: hecho, resultado: true },
  ocultar: { llamar: (a) => a.ocultar(CHAT), exito: hecho, resultado: { success: true } },
};

const NOMBRES = Object.keys(CASOS) as NombreAccion[];

/** Lo que devuelve cada accion cuando, en lugar de un token, el llavero da un aviso para la persona. */
function conAviso(texto: string): Record<NombreAccion, unknown> {
  return { enviar: { error: texto }, ocultar: { error: texto }, leer: false };
}

/** Los dos momentos en que el llavero puede fallar: al primer token o al renovar tras un 401. */
function momentos(error: Error) {
  return [
    { momento: "primera llamada", tokens: [error], respuestas: (): Contestacion[] => [], peticiones: 0 },
    { momento: "al renovar tras un 401", tokens: [TOKEN_1, error], respuestas: (): Contestacion[] => [sesion()], peticiones: 1 },
  ];
}

// --- pruebas ----------------------------------------------------------------

test("el token va solo en Authorization: la URL es exactamente /api/chat/como y el cuerpo no lo contiene; credentials omit", async () => {
  const foto: ChatAttachment = { path: `${CHAT}/${B}/foto.jpg`, tipo: "image", w: 800, h: 600 };
  const senal = new AbortController().signal;
  const casos: Array<{ nombre: NombreAccion; llamar: (a: AccionesDeOtraCuenta) => Promise<unknown>; respuesta: Response; resultado: unknown; cuerpo: unknown; senal?: AbortSignal }> = [
    {
      nombre: "enviar",
      llamar: (a) => a.enviar(CHAT, "hola", [foto], PRODUCTO, RESPONDIDO, MENSAJE),
      respuesta: enviado(),
      resultado: { success: true, data: { id: MENSAJE } },
      cuerpo: { accion: "enviar", chatId: CHAT, texto: "hola", adjuntos: [foto], inquiryProductId: PRODUCTO, replyToMessageId: RESPONDIDO, clave: MENSAJE },
    },
    { nombre: "leer", llamar: (a) => a.leer(CHAT, senal), respuesta: hecho(), resultado: true, cuerpo: { accion: "leer", chatId: CHAT }, senal },
    { nombre: "ocultar", llamar: (a) => a.ocultar(CHAT), respuesta: hecho(), resultado: { success: true }, cuerpo: { accion: "ocultar", chatId: CHAT } },
  ];
  for (const caso of casos) {
    const { acciones, llavero, red, cliente } = escenario({ respuestas: [caso.respuesta] });

    assert.deepEqual(await caso.llamar(acciones), caso.resultado, caso.nombre);

    assert.deepEqual(llavero.llamadas, [{ userId: B, rechazado: undefined }], caso.nombre);
    assert.equal(red.peticiones.length, 1, caso.nombre);
    const { url, init } = red.peticiones[0]!;
    // Exactamente la ruta: sin query, sin id de cuenta, sin token.
    assert.equal(url, RUTA, caso.nombre);
    assert.equal(init.method, "POST", caso.nombre);
    // La cookie de la cuenta activa no viaja junto al token de B.
    assert.equal(init.credentials, "omit", caso.nombre);
    assert.equal(init.cache, "no-store", caso.nombre);
    const cabeceras = new Headers(init.headers);
    assert.equal(cabeceras.get("authorization"), `Bearer ${TOKEN_1}`, caso.nombre);
    assert.deepEqual([...cabeceras.keys()].sort(), ["authorization", "content-type"], caso.nombre);
    assert.equal(typeof init.body, "string", caso.nombre);
    assert.ok(!String(init.body).includes(TOKEN_1), `${caso.nombre}: el cuerpo lleva el token`);
    // Solo la accion: ni el token ni el userId de la cuenta. La identidad sale del token, en el servidor.
    assert.deepEqual(JSON.parse(String(init.body)), caso.cuerpo, caso.nombre);
    assert.equal(init.signal, caso.senal, caso.nombre);
    assert.deepEqual(cliente.peticiones, [], caso.nombre);
  }
});

test("enviar manda el texto tal cual y solo las claves que recibe", async () => {
  // El nucleo limpia el texto una sola vez (prevalidarTexto no es idempotente):
  // el adaptador no lo toca.
  const casos: Array<[Parameters<AccionesDeOtraCuenta["enviar"]>, unknown]> = [
    [[CHAT, "  <b> hola </b>  ", []], { accion: "enviar", chatId: CHAT, texto: "  <b> hola </b>  ", adjuntos: [] }],
    [[CHAT, "hola", [], null, null], { accion: "enviar", chatId: CHAT, texto: "hola", adjuntos: [], inquiryProductId: null, replyToMessageId: null }],
  ];
  for (const [argumentos, cuerpo] of casos) {
    const { acciones, red } = escenario({ respuestas: [enviado()] });
    await acciones.enviar(...argumentos);
    assert.deepEqual(JSON.parse(String(red.peticiones[0]?.init.body)), cuerpo);
  }
});

test("401 pide un token con el rechazado y reintenta una vez", async () => {
  for (const nombre of NOMBRES) {
    const caso = CASOS[nombre];
    const { acciones, llavero, red } = escenario({ respuestas: [sesion(), caso.exito()] });

    assert.deepEqual(await caso.llamar(acciones), caso.resultado, nombre);

    assert.deepEqual(llavero.llamadas, [{ userId: B, rechazado: undefined }, { userId: B, rechazado: TOKEN_1 }], nombre);
    assert.deepEqual(autorizaciones(red.peticiones), [`Bearer ${TOKEN_1}`, `Bearer ${TOKEN_2}`], nombre);
    // La misma peticion; solo cambia el token.
    assert.equal(red.peticiones[1]?.init.body, red.peticiones[0]?.init.body, nombre);
    assert.equal(red.peticiones[1]?.url, RUTA, nombre);
  }

  // leer reintenta con la misma señal: si se aborta, tampoco espera el reintento.
  const senal = new AbortController().signal;
  const { acciones, red } = escenario({ respuestas: [sesion(), hecho()] });
  assert.equal(await acciones.leer(CHAT, senal), true);
  assert.deepEqual(
    red.peticiones.map(({ init }) => init.signal),
    [senal, senal],
  );
});

/** Lo que tarde `promesa`, o "sigue esperando" si pasa de `ms`: una espera sin fin no cuelga la prueba. */
function aTiempo<T>(promesa: Promise<T>, ms = 300): Promise<T | "sigue esperando"> {
  let reloj: ReturnType<typeof setTimeout> | undefined;
  const plazo = new Promise<"sigue esperando">((r) => {
    reloj = setTimeout(() => r("sigue esperando"), ms);
  });
  return Promise.race([promesa, plazo]).finally(() => clearTimeout(reloj));
}

/** Deja correr lo que este pendiente (token, red, reintento): todo son microtareas. */
const asentar = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

/** Un llavero que contesta `previos` en orden y despues se queda esperando hasta contestar(). */
function llaveroQueEspera(previos: readonly string[]) {
  const pendientes = [...previos];
  const llamadas: Array<string | undefined> = [];
  let contestarA: (resultado: string | Error) => void = () => {};
  const token = (_userId: string, rechazado?: string): Promise<string> => {
    llamadas.push(rechazado);
    const siguiente = pendientes.shift();
    if (siguiente !== undefined) return Promise.resolve(siguiente);
    return new Promise((resolver, rechazar) => {
      contestarA = (resultado) => (resultado instanceof Error ? rechazar(resultado) : resolver(resultado));
    });
  };
  return { token, llamadas, contestar: (resultado: string | Error) => contestarA(resultado) };
}

test("leer con la señal ya abortada da false en el acto: ni token ni red", async () => {
  const controlador = new AbortController();
  controlador.abort();
  const { acciones, llavero, red } = escenario({ respuestas: [hecho()] });
  assert.equal(await acciones.leer(CHAT, controlador.signal), false);
  assert.deepEqual(llavero.llamadas, []);
  assert.deepEqual(red.peticiones, []);
});

test("leer abortado mientras espera al llavero da false sin esperarlo, y lo que conteste después no sale a la red", async () => {
  const casos = [
    { momento: "primer token", previos: [], respuestas: [] as Contestacion[] },
    { momento: "token renovado tras un 401", previos: [TOKEN_1], respuestas: [sesion()] },
  ];
  for (const { momento, previos, respuestas } of casos) {
    const llavero = llaveroQueEspera(previos);
    const red = redFalsa([...respuestas, hecho()]);
    const { leer } = accionesDeOtraCuenta({
      userId: B,
      nombre: NOMBRE,
      token: llavero.token,
      supabase: clienteFalso(() => Response.json({ message: "no se usa" }, { status: 500 })).supabase,
      fetch: red.fetchFalso,
    });
    const controlador = new AbortController();
    const pedido = leer(CHAT, controlador.signal);
    await asentar();
    // El llavero tiene la llamada en curso (en un movil, el candado de otra pestaña).
    assert.equal(llavero.llamadas.length, previos.length + 1, momento);
    controlador.abort();
    assert.equal(await aTiempo(pedido), false, momento);
    // Contesta tarde: el token ya no se usa.
    llavero.contestar(TOKEN_2);
    await asentar();
    assert.equal(red.peticiones.length, respuestas.length, momento);
  }
});

test("si pedir el token lanza en el acto, sin promesa, leer da false igual que con un rechazo y no deja oyendo a la señal", async () => {
  const lanza = (): Promise<string> => {
    throw new Error("el llavero lanzo al llamarlo");
  };
  const rechaza = async (): Promise<string> => {
    throw new Error("el llavero rechazo");
  };
  for (const [como, token] of [["lanza", lanza], ["rechaza", rechaza]] as const) {
    const red = redFalsa([hecho()]);
    const { leer } = accionesDeOtraCuenta({
      userId: B,
      nombre: NOMBRE,
      token,
      supabase: clienteFalso(() => Response.json({ message: "no se usa" }, { status: 500 })).supabase,
      fetch: red.fetchFalso,
    });
    const controlador = new AbortController();
    assert.equal(await leer(CHAT, controlador.signal), false, como);
    // El oyente del aborto se quita tambien cuando pedir lanza antes de dar su promesa.
    assert.equal(getEventListeners(controlador.signal, "abort").length, 0, como);
    assert.deepEqual(red.peticiones, [], como);
  }
});

test("un segundo 401 no reintenta: enviar y ocultar dan su texto y leer da false", async () => {
  const esperados: Record<NombreAccion, unknown> = {
    enviar: { error: NO_SE_PUDO_ENVIAR },
    ocultar: { error: NO_SE_PUDO_OCULTAR },
    leer: false,
  };
  for (const nombre of NOMBRES) {
    const { acciones, llavero, red } = escenario({ respuestas: [sesion(), sesion()] });

    assert.deepEqual(await CASOS[nombre].llamar(acciones), esperados[nombre], nombre);

    assert.equal(llavero.llamadas.length, 2, nombre);
    assert.equal(red.peticiones.length, 2, nombre);
  }
});

test("si el llavero dice vencida, devuelve el aviso de sesión vencida", async () => {
  const esperados = conAviso(sesionVencida(NOMBRE));
  for (const nombre of NOMBRES) {
    for (const { momento, tokens, respuestas, peticiones } of momentos(new SesionDeCuentaNoDisponible("vencida"))) {
      const { acciones, red } = escenario({ tokens, respuestas: respuestas() });
      assert.deepEqual(await CASOS[nombre].llamar(acciones), esperados[nombre], `${nombre}, ${momento}`);
      assert.equal(red.peticiones.length, peticiones, `${nombre}, ${momento}`);
    }
  }
});

test("si el llavero dice fuera, devuelve «Esa cuenta ya no está en este dispositivo.»", async () => {
  const esperados = conAviso(CUENTA_YA_NO_ESTA);
  for (const nombre of NOMBRES) {
    for (const { momento, tokens, respuestas, peticiones } of momentos(new SesionDeCuentaNoDisponible("fuera"))) {
      const { acciones, red } = escenario({ tokens, respuestas: respuestas() });
      assert.deepEqual(await CASOS[nombre].llamar(acciones), esperados[nombre], `${nombre}, ${momento}`);
      assert.equal(red.peticiones.length, peticiones, `${nombre}, ${momento}`);
    }
  }
});

test("sin_red, en_cambio, activa o cualquier otro error del llavero rechazan enviar y ocultar; leer da false", async () => {
  const fallos: Array<[string, () => Error]> = [
    ...(["sin_red", "en_cambio", "activa"] as const satisfies readonly EstadoNoDisponible[]).map(
      (estado): [string, () => Error] => [estado, () => new SesionDeCuentaNoDisponible(estado)],
    ),
    ["otro error", () => new TypeError("sintetico: algo se rompio")],
  ];
  for (const [fallo, crear] of fallos) {
    for (const nombre of NOMBRES) {
      const error = crear();
      for (const { momento, tokens, respuestas, peticiones } of momentos(error)) {
        const { acciones, red } = escenario({ tokens, respuestas: respuestas() });
        const promesa = CASOS[nombre].llamar(acciones);
        const donde = `${fallo}, ${nombre}, ${momento}`;
        if (nombre === "leer") assert.equal(await promesa, false, donde);
        // Como una accion de servidor caida: la caja conserva el texto.
        else await assert.rejects(promesa, (rechazo) => rechazo === error, donde);
        assert.equal(red.peticiones.length, peticiones, donde);
      }
    }
  }
});

test("429 da el mismo texto que la acción", async () => {
  // sendMessage y hideChat devuelven { error: rate.error }, y ese texto lo pone
  // enforce (lib/rate-limit.ts) cuando el limitador dice que no.
  const limitadorQueNiega = { limit: async () => ({ success: false }) } as unknown as Ratelimit;
  const rate = await enforce(limitadorQueNiega, `write:${B}`);
  assert.ok(!rate.ok);

  const esperados: Record<NombreAccion, unknown> = { enviar: { error: rate.error }, ocultar: { error: rate.error }, leer: false };
  for (const nombre of NOMBRES) {
    const { acciones, llavero, red } = escenario({ respuestas: [json(429, { error: "limite" })] });
    assert.deepEqual(await CASOS[nombre].llamar(acciones), esperados[nombre], nombre);
    // Un 429 no se reintenta.
    assert.equal(red.peticiones.length, 1, nombre);
    assert.equal(llavero.llamadas.length, 1, nombre);
  }
});

test("422 devuelve el texto del servidor", async () => {
  const casos: Array<[NombreAccion, string]> = [
    ["enviar", "El mensaje o sus fotos no son válidos"],
    ["enviar", 'new row violates row-level security policy for table "messages"'],
    ["ocultar", "Sin permiso"],
    ["ocultar", "Chat no encontrado"],
  ];
  for (const [nombre, texto] of casos) {
    const { acciones, red } = escenario({ respuestas: [json(422, { error: texto })] });
    assert.deepEqual(await CASOS[nombre].llamar(acciones), { error: texto }, texto);
    assert.equal(red.peticiones.length, 1, texto);
  }
});

test("400 devuelve «Mensaje inválido»", async () => {
  for (const nombre of ["enviar", "ocultar"] as const) {
    const { acciones } = escenario({ respuestas: [json(400, { error: "datos" })] });
    assert.deepEqual(await CASOS[nombre].llamar(acciones), { error: "Mensaje inválido" }, nombre);
  }
});

test("red rechaza la promesa", async () => {
  for (const nombre of ["enviar", "ocultar"] as const) {
    const sinRed = new TypeError("Failed to fetch");
    const { acciones, llavero, red } = escenario({ respuestas: [sinRed] });
    await assert.rejects(CASOS[nombre].llamar(acciones), (rechazo) => rechazo === sinRed, nombre);
    // Sin reintento: no se sabe si llego.
    assert.equal(red.peticiones.length, 1, nombre);
    assert.equal(llavero.llamadas.length, 1, nombre);
  }
});

test("5xx, el 404 del interruptor apagado o una respuesta que no es de la ruta rechazan la promesa", async () => {
  const comunes: Array<[string, () => Response]> = [
    ["503 servicio", () => json(503, { error: "servicio" })],
    ["503 auth", () => json(503, { error: "auth" })],
    ["500", () => json(500, {})],
    ["502 de un proxy", () => html(502)],
    ["404 con el interruptor apagado", () => new Response(null, { status: 404 })],
    ["403 origen", () => json(403, { error: "origen" })],
    ["200 de un portal cautivo", () => html(200)],
    ["422 sin texto", () => json(422, { error: "" })],
    ["422 sin forma", () => json(422, { ok: false })],
    ["422 que no es JSON", () => html(422)],
  ];
  const propios: Array<[NombreAccion, string, () => Response]> = [
    ...comunes.flatMap(([cual, respuesta]) => (["enviar", "ocultar"] as const).map((nombre): [NombreAccion, string, () => Response] => [nombre, cual, respuesta])),
    ["enviar", "200 sin datos", () => json(200, { ok: true })],
    ["enviar", "200 con un id vacio", () => json(200, { ok: true, datos: { id: "" } })],
    ["ocultar", "200 que no dice ok", () => json(200, { ok: false })],
  ];
  for (const [nombre, cual, respuesta] of propios) {
    const { acciones, red } = escenario({ respuestas: [respuesta()] });
    await assert.rejects(
      CASOS[nombre].llamar(acciones),
      (rechazo) => rechazo instanceof Error && !rechazo.message.includes(TOKEN_1),
      `${nombre}: ${cual}`,
    );
    assert.equal(red.peticiones.length, 1, `${nombre}: ${cual}`);
  }
});

test("leer devuelve false sin lanzar ante 401 o red", async () => {
  const casos: Array<[string, Contestacion[], number]> = [
    ["dos 401", [sesion(), sesion()], 2],
    ["sin red", [new TypeError("Failed to fetch")], 1],
    ["abortado", [new DOMException("Aborted", "AbortError")], 1],
    ["no es parte del chat", [json(404, { ok: false })], 1],
    ["chatId invalido", [json(400, { ok: false })], 1],
    ["la RPC fallo", [json(503, { ok: false })], 1],
    ["limite", [json(429, { error: "limite" })], 1],
    ["origen", [json(403, { error: "origen" })], 1],
    ["interruptor apagado", [new Response(null, { status: 404 })], 1],
    ["200 de un portal cautivo", [html(200)], 1],
  ];
  for (const [cual, respuestas, peticiones] of casos) {
    // Suelto, sin `this`: asi lo recibe useVisibleChatRead.
    const { acciones: { leer }, red } = escenario({ respuestas });
    assert.equal(await leer(CHAT, new AbortController().signal), false, cual);
    assert.equal(red.peticiones.length, peticiones, cual);
  }
});

test("anteriores lee con el cliente y el userId de la cuenta, sin pasar por la ruta", async () => {
  const pagina = [
    { id: "m2", chat_id: CHAT, autor_id: OTRA, texto: "dos", created_at: "2026-11-30T00:00:02Z" },
    { id: "m1", chat_id: CHAT, autor_id: B, texto: "uno", created_at: "2026-11-30T00:00:01Z" },
  ];
  const casos: Array<[string, { comprador_id: string; vendedor_id: string }, unknown]> = [
    ["B vende en el chat", { comprador_id: OTRA, vendedor_id: B }, { items: [...pagina].reverse(), nextCursor: "2026-11-30T00:00:01Z" }],
    // El mismo chat sin B: el userId que manda es el de la cuenta del adaptador.
    ["B no esta en el chat", { comprador_id: OTRA, vendedor_id: OTRA }, { items: [], nextCursor: null, error: "No autorizado" }],
  ];
  for (const [cual, participantes, esperado] of casos) {
    const cliente = clienteFalso((url) =>
      url.pathname.endsWith("/chats")
        ? Response.json({ ...participantes, deleted_at_comprador: null, deleted_at_vendedor: null })
        : Response.json(pagina),
    );
    const llavero = llaveroFalso([TOKEN_1]);
    const red = redFalsa([]);
    const { anteriores } = accionesDeOtraCuenta({ userId: B, nombre: NOMBRE, token: llavero.token, supabase: cliente.supabase, fetch: red.fetchFalso });

    assert.deepEqual(await anteriores(CHAT, CURSOR, 2), esperado, cual);

    assert.equal(cliente.peticiones[0]?.pathname, "/rest/v1/chats", cual);
    assert.deepEqual(red.peticiones, [], cual);
    // Solo se le pregunta una vez, para poder reportar su rechazo; el token no viaja a la ruta.
    assert.deepEqual(llavero.llamadas, [{ userId: B, rechazado: undefined }], cual);
  }

  // El limite llega a la consulta.
  const cliente = clienteFalso((url) =>
    url.pathname.endsWith("/chats")
      ? Response.json({ comprador_id: OTRA, vendedor_id: B, deleted_at_comprador: null, deleted_at_vendedor: null })
      : Response.json([]),
  );
  const { anteriores } = accionesDeOtraCuenta({ userId: B, nombre: NOMBRE, token: llaveroFalso([]).token, supabase: cliente.supabase });
  await anteriores(CHAT, CURSOR, 7);
  assert.deepEqual(cliente.peticiones.map((url) => url.pathname), ["/rest/v1/chats", "/rest/v1/messages"]);
  assert.equal(cliente.peticiones[1]?.searchParams.get("limit"), "7");
});
