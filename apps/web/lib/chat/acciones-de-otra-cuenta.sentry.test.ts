/**
 * acciones-de-otra-cuenta + Sentry: cada accion rechazada de la otra cuenta
 * deja un `warning` con mensaje fijo y solo etiquetas: la accion y el estado
 * del llavero o el status HTTP. Nada en `extra`, ni tokens, ni ids, ni texto
 * del chat. Lo que le llega a quien llama no cambia.
 *
 * Se carga el archivo real con Sentry cambiado por un espia (cargarReal). El
 * llavero se sustituye por el real de la prueba para que `instanceof` coincida.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "@supabase/supabase-js";
import { SesionDeCuentaNoDisponible, type EstadoNoDisponible } from "@/lib/cuentas/llavero";
import type { Database } from "@/types/database.types";
import { cargarReal, sentryEspia } from "../pruebas/cargar-real";
import type { accionesDeOtraCuenta as AccionesDeOtraCuenta } from "./acciones-de-otra-cuenta";

const B = "00000000-0000-4000-8000-00000000000b";
const CHAT = "10000000-0000-4000-8000-000000000001";
const TEXTO = "texto-privado-del-chat";
const TOKEN_1 = "cabecera-sintetica.carga-de-b.firma-uno";
const TOKEN_2 = "cabecera-sintetica.carga-de-b.firma-dos";
const MENSAJE_FIJO = "Accion de otra cuenta rechazada";

type Construir = typeof AccionesDeOtraCuenta;

async function cargar(enLaApp?: ReturnType<typeof sentryEspia>) {
  // getClient: reportarMensaje (lib/observability/reportar) usa @sentry/nextjs
  // solo si tiene cliente. En la app nativa no lo tiene y sale por su SDK.
  const sentry = { ...sentryEspia(), getClient: () => (enLaApp ? undefined : {}) };
  const modulo = await cargarReal<{ accionesDeOtraCuenta: Construir }>("lib/chat/acciones-de-otra-cuenta.ts", {
    stubs: {
      "@sentry/nextjs": sentry,
      "./sentry-nativo": { sdkDeLaApp: async () => enLaApp ?? null },
      "@/lib/cuentas/llavero": { SesionDeCuentaNoDisponible },
    },
  });
  return { construir: modulo.accionesDeOtraCuenta, sentry };
}

function armar(construir: Construir, tokens: ReadonlyArray<string | Error>, respuestas: ReadonlyArray<Response | Error>) {
  const pendientesT = [...tokens];
  const pendientesR = [...respuestas];
  const supabase = createClient<Database>("https://sintetico.supabase.invalid", "anon-sintetica");
  return construir({
    userId: B,
    nombre: "Tacos Lupe",
    supabase,
    token: async () => {
      const t = pendientesT.shift();
      if (t === undefined) throw new Error("un token de mas");
      if (t instanceof Error) throw t;
      return t;
    },
    fetch: async () => {
      const r = pendientesR.shift();
      if (r === undefined) throw new Error("una peticion de mas");
      if (r instanceof Error) throw r;
      return r;
    },
  });
}

const json = (status: number, cuerpo: unknown): Response => Response.json(cuerpo, { status });

type Accion = "enviar" | "leer" | "ocultar";
const LLAMAR: Record<Accion, (a: ReturnType<Construir>) => Promise<unknown>> = {
  enviar: (a) => a.enviar(CHAT, TEXTO, []),
  leer: (a) => a.leer(CHAT),
  ocultar: (a) => a.ocultar(CHAT),
};
const ACCIONES = Object.keys(LLAMAR) as Accion[];

/** Una sola llamada, con el mensaje fijo, `warning` y SOLO estas etiquetas. */
function unaAdvertencia(sentry: ReturnType<typeof sentryEspia>, tags: Record<string, string>, nombre: string): void {
  assert.deepEqual(sentry.captureException.llamadas, [], `${nombre}: sin captureException`);
  assert.equal(sentry.captureMessage.llamadas.length, 1, nombre);
  const [mensaje, opciones] = sentry.captureMessage.llamadas[0]!;
  assert.equal(mensaje, MENSAJE_FIJO, nombre);
  assert.deepEqual(opciones, { level: "warning", tags }, nombre);
  const todo = JSON.stringify(sentry.captureMessage.llamadas);
  for (const secreto of [TOKEN_1, TOKEN_2, B, CHAT, TEXTO]) {
    assert.ok(!todo.includes(secreto), `${nombre}: el reporte lleva ${secreto}`);
  }
}

test("estado del llavero: cada estado se reporta con la accion y el estado, y quien llama recibe lo de siempre", async () => {
  const estados: EstadoNoDisponible[] = ["vencida", "fuera", "sin_red", "activa", "en_cambio"];
  for (const accion of ACCIONES) {
    for (const estado of estados) {
      const nombre = `${accion}/${estado}`;
      const { construir, sentry } = await cargar();
      const acciones = armar(construir, [new SesionDeCuentaNoDisponible(estado)], []);

      if (estado === "vencida" || estado === "fuera") {
        const r = await LLAMAR[accion](acciones);
        assert.ok(r === false || (typeof r === "object" && r !== null && "error" in r), nombre);
      } else if (accion === "leer") {
        assert.equal(await LLAMAR[accion](acciones), false, nombre);
      } else {
        await assert.rejects(LLAMAR[accion](acciones), SesionDeCuentaNoDisponible, nombre);
      }
      unaAdvertencia(sentry, { accion, estado }, nombre);
    }
  }
});

test("el llavero que falla al renovar tras un 401 tambien se reporta, una vez", async () => {
  const { construir, sentry } = await cargar();
  const acciones = armar(construir, [TOKEN_1, new SesionDeCuentaNoDisponible("vencida")], [json(401, { error: "sesion" })]);
  await ocultarSinFallo(acciones);
  unaAdvertencia(sentry, { accion: "ocultar", estado: "vencida" }, "renovar");
});

async function ocultarSinFallo(acciones: ReturnType<Construir>): Promise<void> {
  assert.ok("error" in ((await acciones.ocultar(CHAT)) as object));
}

test("status HTTP: 5xx, 404 y un cuerpo que no es el esperado se reportan con la accion y el status", async () => {
  const casos: Array<[string, Response, string]> = [
    ["500", json(500, { error: "servicio" }), "500"],
    ["503", json(503, { error: "auth" }), "503"],
    ["404 interruptor", new Response(null, { status: 404 }), "404"],
    ["200 sin forma", json(200, { otra: "cosa" }), "200"],
  ];
  for (const accion of ["enviar", "ocultar"] as const) {
    for (const [caso, respuesta, status] of casos) {
      const nombre = `${accion}/${caso}`;
      const { construir, sentry } = await cargar();
      await assert.rejects(LLAMAR[accion](armar(construir, [TOKEN_1], [respuesta])), nombre);
      unaAdvertencia(sentry, { accion, status }, nombre);
    }
  }
});

test("status HTTP en leer: sigue dando false y se reporta", async () => {
  for (const [caso, respuesta, status] of [
    ["503", json(503, { ok: false }), "503"],
    ["404", json(404, { ok: false }), "404"],
    ["200 sin forma", json(200, { otra: "cosa" }), "200"],
  ] as const) {
    const { construir, sentry } = await cargar();
    assert.equal(await armar(construir, [TOKEN_1], [respuesta]).leer(CHAT), false, caso);
    unaAdvertencia(sentry, { accion: "leer", status }, caso);
  }
});

test("el servidor rechaza tambien el token renovado: 401, un reporte", async () => {
  for (const accion of ACCIONES) {
    const { construir, sentry } = await cargar();
    const acciones = armar(construir, [TOKEN_1, TOKEN_2], [json(401, { error: "sesion" }), json(401, { error: "sesion" })]);
    await LLAMAR[accion](acciones);
    unaAdvertencia(sentry, { accion, status: "401" }, accion);
  }
});

/** Un cliente de la cuenta con PostgREST falso: contesta `chat` a la lectura del chat y `mensajes` a la de mensajes. */
function clienteConPostgrest(tokenDelCliente: () => Promise<string>, chat: unknown, mensajes: unknown) {
  return createClient<Database>("https://sintetico.supabase.invalid", "anon-sintetica", {
    accessToken: tokenDelCliente,
    global: {
      fetch: async (entrada) => {
        const url = new URL(entrada instanceof Request ? entrada.url : String(entrada));
        return Response.json(url.pathname.endsWith("/chats") ? chat : mensajes);
      },
    },
  });
}

test("anteriores: un rechazo del llavero deja un warning con etiquetas solamente y el resultado no cambia", async () => {
  for (const estado of ["vencida", "fuera", "sin_red", "activa", "en_cambio"] as const) {
    const { construir, sentry } = await cargar();
    const falla = async (): Promise<string> => {
      throw new SesionDeCuentaNoDisponible(estado);
    };
    const supabase = clienteConPostgrest(falla, [], []);
    const acciones = construir({ userId: B, nombre: "Tacos Lupe", supabase, token: falla });

    const resultado = await acciones.anteriores(CHAT, "2026-12-01T00:00:00Z");

    assert.equal(resultado.items.length, 0, estado);
    assert.ok(resultado.error, `${estado}: el error le sigue llegando a quien llama`);
    unaAdvertencia(sentry, { accion: "anteriores", estado }, estado);
  }
});

test("anteriores: con token y respuesta valida no reporta nada", async () => {
  const { construir, sentry } = await cargar();
  const ok = async (): Promise<string> => TOKEN_1;
  const chat = { comprador_id: B, vendedor_id: B, deleted_at_comprador: null, deleted_at_vendedor: null };
  const supabase = clienteConPostgrest(ok, chat, []);
  const acciones = construir({ userId: B, nombre: "Tacos Lupe", supabase, token: ok });
  assert.deepEqual(await acciones.anteriores(CHAT, "2026-12-01T00:00:00Z"), { items: [], nextCursor: null });
  assert.equal(sentry.captureMessage.llamadas.length, 0);
  assert.equal(sentry.captureException.llamadas.length, 0);
});

/** Deja correr lo que este pendiente (token, red, cuerpo): todo son microtareas. */
const asentar = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

/** Lo que tarde `promesa`, o "sigue esperando" si pasa de `ms`: una espera sin fin no cuelga la prueba. */
function aTiempo<T>(promesa: Promise<T>, ms = 300): Promise<T | "sigue esperando"> {
  let reloj: ReturnType<typeof setTimeout> | undefined;
  const plazo = new Promise<"sigue esperando">((r) => {
    reloj = setTimeout(() => r("sigue esperando"), ms);
  });
  return Promise.race([promesa, plazo]).finally(() => clearTimeout(reloj));
}

test("leer abortado no reporta nada: ya abortado, esperando al llavero o leyendo la respuesta", async () => {
  const supabase = createClient<Database>("https://sintetico.supabase.invalid", "anon-sintetica");

  // Ya abortada al llamar.
  {
    const { construir, sentry } = await cargar();
    const controlador = new AbortController();
    controlador.abort();
    assert.equal(await armar(construir, [new SesionDeCuentaNoDisponible("sin_red")], []).leer(CHAT, controlador.signal), false);
    assert.deepEqual(sentry.captureMessage.llamadas, [], "ya abortada");
  }

  // Abortada mientras espera al llavero, que despues dice que no.
  for (const estado of ["vencida", "sin_red"] as const) {
    const { construir, sentry } = await cargar();
    let contestar: (error: Error) => void = () => {};
    const token = (): Promise<string> =>
      new Promise((_, rechazar) => {
        contestar = rechazar;
      });
    const acciones = construir({ userId: B, nombre: "Tacos Lupe", supabase, token, fetch: async () => json(200, { ok: true }) });
    const controlador = new AbortController();
    const pedido = acciones.leer(CHAT, controlador.signal);
    controlador.abort();
    const resultado = await aTiempo(pedido);
    contestar(new SesionDeCuentaNoDisponible(estado));
    await pedido;
    await asentar();
    assert.equal(resultado, false, estado);
    assert.deepEqual(sentry.captureMessage.llamadas, [], `esperando al llavero, ${estado}`);
  }

  // Abortada con la respuesta ya en camino: el cuerpo no se termina de leer.
  {
    const { construir, sentry } = await cargar();
    const controlador = new AbortController();
    const cuerpo = new ReadableStream<Uint8Array>({
      start(flujo) {
        controlador.signal.addEventListener("abort", () => flujo.error(new DOMException("The operation was aborted.", "AbortError")), { once: true });
      },
    });
    const respuesta = new Response(cuerpo, { status: 200, headers: { "content-type": "application/json" } });
    const pedido = armar(construir, [TOKEN_1], [respuesta]).leer(CHAT, controlador.signal);
    await asentar();
    controlador.abort();
    assert.equal(await aTiempo(pedido), false);
    assert.deepEqual(sentry.captureMessage.llamadas, [], "leyendo la respuesta");
  }

  // Un 422 abortado con su cuerpo a medio leer: leer lo lee para saber si cumple
  // el contrato, y un aborto en esa lectura no es un rechazo del servidor.
  {
    const { construir, sentry } = await cargar();
    const controlador = new AbortController();
    const cuerpo = new ReadableStream<Uint8Array>({
      start(flujo) {
        controlador.signal.addEventListener("abort", () => flujo.error(new DOMException("The operation was aborted.", "AbortError")), { once: true });
      },
    });
    const respuesta = new Response(cuerpo, { status: 422, headers: { "content-type": "application/json" } });
    const pedido = armar(construir, [TOKEN_1], [respuesta]).leer(CHAT, controlador.signal);
    await asentar();
    controlador.abort();
    assert.equal(await aTiempo(pedido), false);
    assert.deepEqual(sentry.captureMessage.llamadas, [], "leyendo el cuerpo de un 422");
  }
});

test("lo que no se reporta: exito, 429, 422, red caida y senal abortada", async () => {
  const { construir, sentry } = await cargar();
  await armar(construir, [TOKEN_1], [json(200, { ok: true, datos: { id: "m1" } })]).enviar(CHAT, TEXTO, []);
  await armar(construir, [TOKEN_1], [json(200, { ok: true })]).ocultar(CHAT);
  await armar(construir, [TOKEN_1], [json(200, { ok: true })]).leer(CHAT);
  await armar(construir, [TOKEN_1], [json(429, { error: "limite" })]).enviar(CHAT, TEXTO, []);
  await armar(construir, [TOKEN_1], [json(422, { error: "Mensaje invalido" })]).enviar(CHAT, TEXTO, []);
  await armar(construir, [TOKEN_1], [new TypeError("fetch failed")]).leer(CHAT);
  assert.deepEqual(sentry.captureMessage.llamadas, []);
  assert.deepEqual(sentry.captureException.llamadas, []);
});

test("un 400 de la ruta se reporta en las tres acciones: es un contrato roto o un cliente viejo, y la persona solo ve «Mensaje inválido»", async () => {
  for (const accion of ACCIONES) {
    const { construir, sentry } = await cargar();
    const r = await LLAMAR[accion](armar(construir, [TOKEN_1], [json(400, { error: "cuerpo" })]));
    // Lo que le llega a quien llama no cambia.
    if (accion === "leer") assert.equal(r, false);
    else assert.deepEqual(r, { error: "Mensaje inválido" });
    unaAdvertencia(sentry, { accion, status: "400" }, accion);
  }
});

test("en la app nativa el rechazo sale por el SDK de la app, no por el de la web, que alli no tiene cliente", async () => {
  for (const accion of ACCIONES) {
    const app = sentryEspia();
    const { construir, sentry } = await cargar(app);
    await LLAMAR[accion](armar(construir, [TOKEN_1], [json(400, { error: "cuerpo" })]));
    // El SDK de la app se pide de forma asincrona: el reporte sale un turno despues.
    await new Promise((listo) => setImmediate(listo));
    assert.deepEqual(sentry.captureMessage.llamadas, [], `${accion}: nada por el SDK de la web`);
    unaAdvertencia(app, { accion, status: "400" }, accion);
  }
});

test("un Sentry que lanza no cambia lo que recibe quien llama: reportar nunca rompe la accion", async () => {
  const sentryRoto = {
    getClient: () => ({}),
    captureException: () => {
      throw new Error("el SDK fallo");
    },
    captureMessage: () => {
      throw new Error("el SDK fallo");
    },
  };
  const modulo = await cargarReal<{ accionesDeOtraCuenta: Construir }>("lib/chat/acciones-de-otra-cuenta.ts", {
    stubs: { "@sentry/nextjs": sentryRoto, "@/lib/cuentas/llavero": { SesionDeCuentaNoDisponible } },
  });
  const construir = modulo.accionesDeOtraCuenta;
  // 5xx: rechaza con el error de siempre, no con el del SDK.
  await assert.rejects(armar(construir, [TOKEN_1], [json(500, { error: "x" })]).enviar(CHAT, TEXTO, []), /Respuesta inesperada del servidor \(500\)/);
  // 400: el texto de siempre.
  assert.deepEqual(await armar(construir, [TOKEN_1], [json(400, { error: "x" })]).ocultar(CHAT), { error: "Mensaje inválido" });
  // El llavero dice vencida: el aviso de siempre.
  const vencida = await armar(construir, [new SesionDeCuentaNoDisponible("vencida")], []).ocultar(CHAT);
  assert.ok("error" in (vencida as object));
  // El token renovado tambien rechazado: el texto de siempre.
  const rechazado = await armar(construir, [TOKEN_1, TOKEN_2], [json(401, { error: "s" }), json(401, { error: "s" })]).ocultar(CHAT);
  assert.deepEqual(rechazado, { error: "No se pudo ocultar el chat. Intenta de nuevo." });
  // leer: false, sin rechazar (su respuesta del servidor y su llavero fallan los dos con el SDK roto).
  assert.equal(await armar(construir, [TOKEN_1], [json(503, { ok: false })]).leer(CHAT), false);
  assert.equal(await armar(construir, [new SesionDeCuentaNoDisponible("sin_red")], []).leer(CHAT), false);
  // anteriores: el rechazo del llavero se reporta aparte y el resultado es el de siempre:
  // el mismo que con un SDK que funciona, con items vacios y el texto de error de la base.
  const anterioresCon = (alConstruir: Construir) =>
    alConstruir({
      userId: B,
      nombre: "Tacos Lupe",
      supabase: createClient<Database>("https://sintetico.supabase.invalid", "anon-sintetica", {
        global: { fetch: async () => json(500, { message: "x" }) },
      }),
      token: async () => {
        throw new SesionDeCuentaNoDisponible("vencida");
      },
    }).anteriores(CHAT, "2026-12-01T00:00:00Z");
  const conSdkSano = await anterioresCon((await cargar()).construir);
  const conSdkRoto = await anterioresCon(construir);
  assert.deepEqual(conSdkRoto.items, []);
  assert.equal(conSdkRoto.nextCursor, null);
  assert.ok(conSdkRoto.error, "el error le sigue llegando a quien llama");
  assert.deepEqual(conSdkRoto, conSdkSano);
});

test("leer reporta un 422 fuera de contrato, una vez, y no uno con su cuerpo valido", async () => {
  // marcarLeido nunca contesta 422: sin `{ error }` valido es un contrato roto.
  const fueraDeContrato: Array<[string, () => Response]> = [
    ["objeto vacio", () => json(422, {})],
    ["error vacio", () => json(422, { error: "" })],
    ["error que no es texto", () => json(422, { error: 5 })],
    ["no es JSON", () => new Response("no es json", { status: 422 })],
  ];
  for (const [caso, respuesta] of fueraDeContrato) {
    const { construir, sentry } = await cargar();
    assert.equal(await armar(construir, [TOKEN_1], [respuesta()]).leer(CHAT), false, caso);
    unaAdvertencia(sentry, { accion: "leer", status: "422" }, caso);
  }

  const { construir, sentry } = await cargar();
  assert.equal(await armar(construir, [TOKEN_1], [json(422, { error: "Mensaje invalido" })]).leer(CHAT), false);
  assert.deepEqual(sentry.captureMessage.llamadas, [], "con su cuerpo valido no se reporta");
});

test("leer sigue las mismas exclusiones: 429 y 422 con cuerpo valido dan false sin reporte (leer corre en cada chat y cada mensaje)", async () => {
  for (const [caso, respuesta] of [
    ["429", json(429, { error: "limite" })],
    ["422", json(422, { error: "Mensaje invalido" })],
  ] as const) {
    const { construir, sentry } = await cargar();
    assert.equal(await armar(construir, [TOKEN_1], [respuesta]).leer(CHAT), false, caso);
    assert.deepEqual(sentry.captureMessage.llamadas, [], caso);
    assert.deepEqual(sentry.captureException.llamadas, [], caso);
  }
});
