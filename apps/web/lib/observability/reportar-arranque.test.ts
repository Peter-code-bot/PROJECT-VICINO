/**
 * reportar.ts en la app mientras el SDK de Sentry arranca, y cuando no arranca.
 *
 * En la app, un reporte espera a sdkDeLaApp(), que espera al arranque que
 * instrumentation-client.ts puso en marcha. Estas pruebas fijan las dos salidas
 * de esa espera:
 * - si el arranque termina, llega lo que se reporto mientras tanto;
 * - si falla, o si el SDK lanza al reportar, quien reporta sigue sin enterarse
 *   y no queda ninguna promesa rechazada sin atender.
 *
 * Van aparte de reportar.test.ts porque alli el SDK ya arranco antes de la
 * primera prueba, y necesitan su propio proceso (el de siempre con node --test):
 * con --test-isolation=none, reportar.test.ts arrancaria antes el SDK aqui.
 * Cada prueba carga su propio reportar.ts, con su propio arranque, y la del
 * arranque lento es la unica que inicia el SDK React real.
 *
 * Limite que no cubren: el arranque espera al puente 5 s como mucho
 * (crearInicializadorSentry). Si el puente responde despues, el SDK arranca,
 * pero lo reportado durante esos 5 s se pierde.
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, test } from "node:test";
import { cargarReal } from "../pruebas/cargar-real";
import type { crearInicializadorSentry } from "./sentry-nativo";

type Modulos = Awaited<ReturnType<Parameters<typeof crearInicializadorSentry>[0]>>;
type OpcionesNativas = Parameters<Modulos[0]["init"]>[0];
type Sobre = [unknown, Array<[{ type: string }, Record<string, unknown>]>];
type Reportar = typeof import("./reportar");

const react = createRequire(import.meta.url)("@sentry/react") as Modulos[1];
const sobres: Sobre[] = [];
const esperar = (ms: number) => new Promise((listo) => setTimeout(listo, ms));
const ventanaPrevia = Object.getOwnPropertyDescriptor(globalThis, "window");

before(() => {
  // La app en Android: @sentry/nextjs sin cliente, como alli.
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { Capacitor: { getPlatform: () => "android", isNativePlatform: () => true } },
  });
});

after(async () => {
  await react.close(1_000);
  if (ventanaPrevia) Object.defineProperty(globalThis, "window", ventanaPrevia);
  else Reflect.deleteProperty(globalThis, "window");
});

/**
 * @sentry/nextjs sin cliente, como en la app. Las pruebas que lo usan no
 * dependen de que el paquete real siga sin cliente en este proceso; si alguien
 * reporta por el, queda anotado.
 */
function nextjsSinCliente(llamadas: string[]) {
  return {
    getClient: () => undefined,
    captureException: () => llamadas.push("nextjs.captureException"),
    captureMessage: () => llamadas.push("nextjs.captureMessage"),
  };
}

/** Recoge las promesas rechazadas sin atender mientras corre `cuerpo`. */
async function sinRechazosSueltos(cuerpo: () => Promise<void>): Promise<unknown[]> {
  const rechazos: unknown[] = [];
  const alRechazo = (motivo: unknown) => rechazos.push(motivo);
  process.on("unhandledRejection", alRechazo);
  try {
    await cuerpo();
    // Un rechazo sin atender se avisa despues de vaciar las microtareas.
    await esperar(20);
  } finally {
    process.off("unhandledRejection", alRechazo);
  }
  return rechazos;
}

test("lo que se reporta mientras arranca el SDK de la app llega cuando el arranque termina", async () => {
  let arranques = 0;
  let terminarArranque: (() => void) | undefined;
  // @sentry/capacitor sin puente y lento: el arranque queda en curso hasta terminarArranque().
  const capacitorLento = {
    init: (opciones: OpcionesNativas, alIniciar: (final: object) => void) => {
      arranques++;
      terminarArranque = () =>
        alIniciar({
          ...opciones,
          dsn: "https://sintetico@sintetico.invalid/9",
          transport: () => ({
            send: async (sobre: Sobre) => {
              sobres.push(sobre);
              return { statusCode: 200 };
            },
            flush: async () => true,
          }),
          defaultIntegrations: false,
        });
    },
  };
  const { reportarError, reportarMensaje } = await cargarReal<Reportar>("lib/observability/reportar.ts", {
    stubs: { "@sentry/capacitor": capacitorLento },
  });

  reportarMensaje("sintetico-mensaje-en-el-arranque", { level: "warning", tags: { modulo: "cuentas" } });
  reportarError(new Error("sintetico-error-en-el-arranque"));
  await esperar(20);
  assert.equal(arranques, 1, "los dos reportes esperan al mismo arranque");
  assert.equal(react.getClient(), undefined, "el SDK todavia no arranca");
  assert.ok(terminarArranque, "el arranque quedo en curso");

  terminarArranque();
  await esperar(20);
  await react.flush(2_000);
  const eventos = sobres
    .flatMap((sobre) => sobre[1])
    .filter(([cabecera]) => cabecera.type === "event")
    .map(([, evento]) => JSON.stringify(evento));
  assert.equal(eventos.length, 2, "llegan los dos reportes");
  assert.ok(eventos.some((evento) => evento.includes("sintetico-mensaje-en-el-arranque")));
  assert.ok(eventos.some((evento) => evento.includes("sintetico-error-en-el-arranque")));
});

test("si el SDK de la app no arranca, reportar no lanza y el reporte se pierde, como antes", async () => {
  const llamadas: string[] = [];
  // @sentry/react propio de esta prueba: sin cliente, y anota si alguien reporta por el.
  const reactSinCliente = {
    getClient: () => undefined,
    // Lo que el arranque le pide antes de llamar al puente (sentry-nativo.ts).
    browserTracingIntegration: () => ({ name: "BrowserTracing" }),
    init: () => llamadas.push("init"),
    captureException: () => llamadas.push("captureException"),
    captureMessage: () => llamadas.push("captureMessage"),
  };
  let arranques = 0;
  const capacitorRoto = {
    init: () => {
      arranques++;
      throw new Error("sintetico: el puente nativo no responde");
    },
  };

  const rechazos = await sinRechazosSueltos(async () => {
    const { reportarError, reportarMensaje } = await cargarReal<Reportar>("lib/observability/reportar.ts", {
      stubs: {
        "@sentry/capacitor": capacitorRoto,
        "@sentry/react": reactSinCliente,
        "@sentry/nextjs": nextjsSinCliente(llamadas),
      },
    });
    assert.doesNotThrow(() => reportarError(new Error("sintetico-sin-sdk")));
    assert.doesNotThrow(() => reportarMensaje("sintetico-sin-sdk"));
  });

  assert.equal(arranques, 1, "el arranque llego al puente y el puente lanzo");
  assert.deepEqual(rechazos, [], "ninguna promesa rechazada sin atender");
  assert.deepEqual(llamadas, [], "sin SDK no se reporta por ningun lado");
});

test("si el SDK de la app lanza al reportar, quien reporta no se entera", async () => {
  const llamadas: string[] = [];
  // @sentry/react propio de esta prueba: arrancado, pero cada captura lanza.
  const reactQueLanza = {
    getClient: () => ({}),
    captureException: () => {
      llamadas.push("captureException");
      throw new Error("sintetico: captureException lanzo");
    },
    captureMessage: () => {
      llamadas.push("captureMessage");
      throw new Error("sintetico: captureMessage lanzo");
    },
  };

  const rechazos = await sinRechazosSueltos(async () => {
    const { reportarError, reportarMensaje } = await cargarReal<Reportar>("lib/observability/reportar.ts", {
      stubs: {
        "@sentry/capacitor": { init: () => {} },
        "@sentry/react": reactQueLanza,
        "@sentry/nextjs": nextjsSinCliente(llamadas),
      },
    });
    assert.doesNotThrow(() => reportarError(new Error("sintetico-sdk-que-lanza")));
    assert.doesNotThrow(() => reportarMensaje("sintetico-sdk-que-lanza"));
  });

  assert.deepEqual(llamadas, ["captureException", "captureMessage"], "los dos reportes llegaron al SDK que lanza");
  assert.deepEqual(rechazos, [], "ninguna promesa rechazada sin atender");
});
