import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { inflateSync } from "node:zlib";
import * as Sentry from "@sentry/nextjs";
import { createClient } from "@supabase/supabase-js";
import { quedaHuella } from "../pruebas/huella";
import { antesDeEnviarError } from "./ruido-conocido";
import { REDACTADO } from "./saneo-supabase";
import { sanearBreadcrumb, sanearSpanEnviado } from "./saneo-ubicacion";

const requerir = createRequire(import.meta.url);

// Datos sinteticos. Centro de Puebla (zona por defecto de la app): coordenada de ciudad.
const LAT = "19.0414";
const LNG = "-98.2063";
const UNIVERSIDAD = "Universidad Sintetica de Prueba";
const SUPABASE_SINTETICO = "https://sintetico.supabase.invalid";

type Item = [{ type: string }, Record<string, unknown>];
type Sobre = [unknown, Item[]];
type Gancho = (evento: Sentry.ErrorEvent, pista: Sentry.EventHint) => unknown;

/** Si en el texto sigue alguna de las huellas. */
function quedaAlguna(texto: string, huellas: readonly string[]): boolean {
  return huellas.some((huella) => quedaHuella(texto, huella));
}

test("quedaAlguna no confunde la hora del sobre con la zona del replay_event", () => {
  // Las horas que pone el SDK: llevan "19.04" y no son fugas.
  const conHora = JSON.stringify([{ sent_at: "2026-12-06T10:30:19.045Z" }, [[{ type: "replay_event" }, { timestamp: 1796500019.045 }]]]);
  assert.equal(quedaAlguna(conHora, ["19.04", "98.20"]), false);
  // La zona en las urls del replay_event, si quedara: eso si es fuga.
  const conZona = JSON.stringify([{}, [[{ type: "replay_event" }, { urls: [`https://vicinomarket.com/mapa?lat=${LAT}&lng=${LNG}`] }]]]);
  assert.equal(quedaAlguna(conZona, ["19.04"]), true);
  assert.equal(quedaAlguna(conZona, ["98.20"]), true);
});

/**
 * El CABLEADO de instrumentation-client.ts. En Node, "@sentry/nextjs" resuelve
 * al build de servidor, asi que esto comprueba las opciones que el archivo le
 * pasa a Sentry.init (ganchos, filtro de ruido y sanitizeBody), no el SDK del
 * navegador: ese lo cubre saneo-sentry-navegador.test.ts con las mismas
 * funciones. DSN sintetico y send() interceptado: nada sale a la red.
 */
test("instrumentation-client.ts sanea ubicacion y cuerpos sin perder su filtro de ruido", async () => {
  process.env.NEXT_PUBLIC_SENTRY_DSN = "https://sintetico@sintetico.invalid/2";
  // makeFetchTransport solo existe en el build de navegador de @sentry/nextjs, que es el que
  // Next empaqueta para este archivo. En Node se presta uno de mentira que guarda los sobres.
  const recibidos: unknown[] = [];
  const sdk = requerir("@sentry/nextjs") as Record<string, unknown>;
  sdk.makeFetchTransport = () => ({
    send: async (sobre: unknown) => {
      recibidos.push(sobre);
      return { statusCode: 200 };
    },
    flush: async () => true,
  });
  await import("../../instrumentation-client");

  const cliente = Sentry.getClient();
  assert.ok(cliente, "instrumentation-client.ts no inicio el cliente");
  const opciones = cliente.getOptions();
  assert.equal(opciones.beforeBreadcrumb, sanearBreadcrumb);
  // Una transaccion sale saneada y sin los archivos que bajo la pagina; lo demas que midio, si va.
  const renglon = (op?: string) => ({ op, span_id: "", trace_id: "", start_timestamp: 1, data: {} });
  const mandada = await opciones.beforeSendTransaction?.({
    type: "transaction",
    request: { url: `https://vicinomarket.com/mapa?lat=${LAT}&lng=${LNG}` },
    spans: ["resource.script", "http.client", "resource.img", "resource.other", undefined].map(renglon),
  }, {});
  assert.deepEqual(mandada?.spans?.map(({ op }) => op), ["http.client", undefined]);
  assert.equal(mandada?.request?.url, "https://vicinomarket.com/mapa");
  // El mismo beforeSend que la app nativa: filtro de ruido y saneo.
  assert.equal(opciones.beforeSend, antesDeEnviarError);
  // Y los spans sueltos (INP), que no pasan por beforeSendTransaction.
  assert.equal(opciones.beforeSendSpan, sanearSpanEnviado);
  assert.ok(cliente.getIntegrationByName("SaneoDeReplay"), "falta la integracion que limpia el replay_event");

  // El transporte con el que quedo el cliente limpia los sobres de Replay antes de mandarlos.
  const transporteReal = cliente.getTransport();
  assert.ok(transporteReal);
  const grabacion = `{"segment_id":0}\n${JSON.stringify([
    { type: 4, timestamp: 1, data: { href: `https://vicinomarket.com/admin/users?q=correo%40ejemplo.com`, width: 1, height: 1 } },
  ])}`;
  const sobreDeReplay = [
    { event_id: "r".repeat(32) },
    [
      [{ type: "replay_event" }, { type: "replay_event", urls: [`https://vicinomarket.com/mapa?lat=${LAT}&lng=${LNG}`] }],
      [{ type: "replay_recording", length: grabacion.length }, grabacion],
    ],
  ];
  await transporteReal.send(sobreDeReplay as unknown as Parameters<typeof transporteReal.send>[0]);
  assert.equal(recibidos.length, 1);
  // La grabacion sale comprimida (zlib) tras su cabecera: se descomprime para mirarla.
  const enviado = JSON.stringify(recibidos[0], (_clave, valor: unknown) => {
    if (!(valor instanceof Uint8Array)) return valor;
    const salto = valor.indexOf(10);
    return Buffer.from(valor.subarray(0, salto + 1)).toString("utf8") + inflateSync(valor.subarray(salto + 1)).toString("utf8");
  });
  assert.ok(enviado.includes('"href\\":\\"https://vicinomarket.com/admin/users\\"'), "no se ve la grabacion limpia");
  assert.ok(!quedaAlguna(enviado, ["19.04", "98.20"]), "el replay_event salio con coordenadas");
  assert.ok(!quedaAlguna(enviado, ["correo"]), "la grabacion salio con la busqueda del panel");

  const beforeSend = opciones.beforeSend as Gancho | undefined;
  assert.ok(beforeSend, "falta beforeSend");
  const evento: Sentry.ErrorEvent = {
    type: undefined,
    request: { url: `https://vicinomarket.com/rankings?lat=${LAT}&lng=${LNG}` },
    breadcrumbs: [{ category: "navigation", data: { from: "/", to: `/mapa?lat=${LAT}&lng=${LNG}&radio=3000` } }],
  };
  const limpio = beforeSend(evento, { originalException: new Error("sintetico") }) as Sentry.ErrorEvent;
  assert.equal(limpio.request?.url, "https://vicinomarket.com/rankings");
  assert.deepEqual(limpio.breadcrumbs?.[0]?.data, { from: "/", to: "/mapa" });
  // Lo que ya hacia: tirar el ruido conocido.
  for (const ruido of ["ResizeObserver loop completed with undelivered notifications.", "Non-Error promise rejection captured"]) {
    assert.equal(beforeSend(evento, { originalException: new Error(ruido) }), null);
  }

  const transporte = cliente.getTransport();
  assert.ok(transporte && typeof transporte.send === "function", "sin transporte que interceptar");
  const sobres: Sobre[] = [];
  transporte.send = async (sobre) => {
    sobres.push(sobre as unknown as Sobre);
    return { statusCode: 200 };
  };
  transporte.flush = async () => true;

  const fetchFalso: typeof fetch = async () =>
    new Response(JSON.stringify({ code: "23514", message: "sintetico", details: "sintetico", hint: null }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  const supabase = createClient(SUPABASE_SINTETICO, "llave-anonima-sintetica", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: fetchFalso },
  });
  try {
    // La misma escritura que hace verification-upload.tsx al subir una foto.
    const { error } = await supabase
      .from("seller_verification")
      .update({ status: "pending", document_type: "Credencial Universitaria", university_name: UNIVERSIDAD })
      .eq("id", "00000000-0000-4000-8000-000000000000");
    assert.equal(error?.code, "23514");
    await Sentry.flush(3_000);

    const errores = sobres.flatMap((sobre) => sobre[1]).filter(([cabecera]) => cabecera.type === "event");
    assert.equal(errores.length, 1);
    const contextos = errores[0]?.[1].contexts as { supabase?: { body?: unknown } };
    assert.deepEqual(contextos.supabase?.body, {
      status: "pending",
      document_type: "Credencial Universitaria",
      university_name: REDACTADO,
    });
    // Fuera stacktrace: ContextLines adjunta lineas de codigo fuente, no datos del evento.
    const todo = JSON.stringify(sobres, (clave, valor: unknown) => (clave === "stacktrace" ? undefined : valor));
    assert.ok(!quedaAlguna(todo, [UNIVERSIDAD]), "quedo university_name en lo que se mandaria a Sentry");
  } finally {
    await Sentry.close(2_000);
  }
});
