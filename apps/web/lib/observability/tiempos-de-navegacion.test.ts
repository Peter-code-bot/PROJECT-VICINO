/**
 * Los archivos que baja una pantalla no se mandan a Sentry, pero se tienen que medir. Al volver a
 * una que sale de la memoria, un archivo suele ser lo unico que le dice al SDK cuando acabo: sin
 * el, anota su espera entera como si la pantalla hubiera tardado eso.
 *
 * Las opciones de verdad de instrumentation-client.ts sobre el SDK de navegador de verdad, el que
 * trae @sentry/nextjs. Transporte falso: nada sale a la red.
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { cargarReal, espia } from "../pruebas/cargar-real";

const requerir = createRequire(import.meta.url);
const requerirDeNext = createRequire(path.join(path.dirname(requerir.resolve("@sentry/nextjs/package.json")), "package.json"));
const SentryNavegador = requerirDeNext("@sentry/react") as typeof import("@sentry/react");

type Transaccion = { start_timestamp: number; timestamp: number; spans?: Array<{ op?: string }> };
type Sobre = [unknown, Array<[{ type: string }, Transaccion]>];

const SITIO = "https://vicinomarket.com";
/** Lo que espera el SDK antes de dar por acabada una navegacion. De fabrica es 1 s: aqui no hace falta. */
const ESPERA = 300;

/** La que mide las navegaciones, sin lo que pide un documento: aqui la navegacion la empieza la prueba. */
const queMide: typeof SentryNavegador.browserTracingIntegration = (opciones) =>
  SentryNavegador.browserTracingIntegration({
    ...opciones,
    idleTimeout: ESPERA,
    finalTimeout: ESPERA * 2,
    instrumentNavigation: false,
    instrumentPageLoad: false,
    traceFetch: false,
    traceXHR: false,
  });

test("volver a una pantalla que sale de la memoria se mide en lo que tardo, sin mandar sus archivos", { timeout: 20_000 }, async (t) => {
  let recibir: (transaccion: Transaccion) => void = () => {};
  const recibida = new Promise<Transaccion>((resolver) => {
    recibir = resolver;
  });
  const init = espia<Parameters<typeof SentryNavegador.init>>();
  await cargarReal("instrumentation-client.ts", {
    stubs: {
      "@sentry/nextjs": {
        ...SentryNavegador,
        init,
        browserTracingIntegration: queMide,
        makeFetchTransport: () => ({
          send: async ([, items]: Sobre) => {
            for (const [cabecera, item] of items) if (cabecera.type === "transaction") recibir(item);
            return { statusCode: 200 };
          },
          flush: async () => true,
        }),
      },
    },
  });
  const [opciones] = init.llamadas[0] ?? [];
  assert.ok(opciones, "instrumentation-client.ts no inicio Sentry");
  // Como en Next: la que mide va de fabrica, y una igual en las opciones ocupa su lugar.
  const cliente = SentryNavegador.init({ ...opciones, dsn: "https://sintetico@sintetico.invalid/6", defaultIntegrations: [queMide()] });
  assert.ok(cliente);

  try {
    const navegacion = SentryNavegador.startBrowserTracingNavigationSpan(cliente, { name: "/login" });
    assert.ok(navegacion, "el SDK no empezo a medir la navegacion");
    // Lo que el navegador contesta cuando acaba: una imagen que empezo a los 5 ms y tardo 15.
    const empezo = SentryNavegador.spanToJSON(navegacion).start_timestamp * 1000 - performance.timeOrigin;
    t.mock.method(performance, "getEntries", () => [
      { entryType: "resource", initiatorType: "img", name: `${SITIO}/icons/logo.png`, startTime: empezo + 5, duration: 15 },
    ]);
    Object.assign(globalThis, { addEventListener: () => {}, location: new URL(`${SITIO}/login`) });

    const { start_timestamp: desde, timestamp: hasta, spans } = await recibida;
    assert.equal(Math.round((hasta - desde) * 1000), 20);
    assert.deepEqual(spans ?? [], []);
  } finally {
    await SentryNavegador.close(2_000);
  }
});
