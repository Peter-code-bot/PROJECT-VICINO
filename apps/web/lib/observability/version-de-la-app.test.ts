/**
 * Con que version llega a Sentry un error de la app.
 *
 * La app carga la web publicada, y esa es la misma para todos los telefonos: el
 * codigo no sabe que version tiene cada uno. La app instalada si. Aqui corre el
 * SDK real de Capacitor con un puente nativo fingido, y se mira que recibe el
 * telefono.
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { crearInicializadorSentry } from "./sentry-nativo";

type Modulos = Awaited<ReturnType<Parameters<typeof crearInicializadorSentry>[0]>>;

interface Instalada {
  id: string;
  version: string;
  build: string;
}

interface EventoDeError {
  release?: string;
  dist?: string;
  environment?: string;
}

const requerir = createRequire(import.meta.url);
// Sin DSN el SDK no arranca. Nada sale a la red: el transporte es el puente fingido.
process.env.NEXT_PUBLIC_SENTRY_DSN_MOBILE = "https://sintetico@sintetico.invalid/7";
const METODOS = ["initNativeSdk", "captureEnvelope", "fetchNativeRelease", "fetchNativeSdkInfo", "fetchNativeDeviceContexts", "addBreadcrumb", "setTag", "setExtra", "setUser", "setContext", "closeNativeSdk"];

/** Arranca Sentry como en el telefono, lanza un error y devuelve lo que recibe el lado nativo. */
async function errorDesde(plataforma: "ios" | "android", instalada: Instalada): Promise<{ arranque: Record<string, unknown>; error: EventoDeError }> {
  const recibido: Array<{ metodo: string; datos: Record<string, unknown> }> = [];
  const respuestas: Record<string, unknown> = { fetchNativeRelease: instalada, initNativeSdk: { value: true } };
  const telefono = globalThis as Record<string, unknown>;
  telefono.window = globalThis;
  // El build de Next deja esto en la pagina, y el SDK lo toma si nadie le dice otra cosa.
  telefono.SENTRY_RELEASE = { id: "sha-de-la-web" };
  telefono.androidBridge = plataforma === "android" ? {} : undefined;
  telefono.webkit = plataforma === "ios" ? { messageHandlers: { bridge: {} } } : undefined;
  telefono.Capacitor = {
    PluginHeaders: [{ name: "SentryCapacitor", methods: METODOS.map((name) => ({ name, rtype: "promise" })) }],
    nativePromise: async (_plugin: string, metodo: string, datos: Record<string, unknown>) => {
      recibido.push({ metodo, datos });
      return respuestas[metodo] ?? {};
    },
  };
  // El SDK mira la plataforma una sola vez, al cargarse.
  for (const ruta of Object.keys(requerir.cache)) {
    if (/@sentry|@capacitor/.test(ruta)) Reflect.deleteProperty(requerir.cache, ruta);
  }
  Reflect.deleteProperty(telefono, "__SENTRY__");
  const modulos = [requerir("@sentry/capacitor"), requerir("@sentry/react")] as Modulos;
  assert.equal((await crearInicializadorSentry(async () => modulos).init()).state, "ready");
  modulos[1].captureException(new Error("sintetico"));
  await modulos[1].flush(2_000);

  const sobres = recibido.filter(({ metodo }) => metodo === "captureEnvelope").map(({ datos }) => Buffer.from(String(datos.envelope), "base64").toString("utf8"));
  const error = sobres.flatMap((sobre) => sobre.split("\n")).filter((linea) => linea.includes('"exception"')).map((linea) => JSON.parse(linea) as EventoDeError)[0];
  const arranque = recibido.find(({ metodo }) => metodo === "initNativeSdk")?.datos.options as Record<string, unknown> | undefined;
  assert.ok(error && arranque, `el lado nativo recibio: ${recibido.map(({ metodo }) => metodo).join(", ")}`);
  return { arranque, error };
}

test("un error de iPhone llega con la version de la app de iPhone, no con la de Android", async () => {
  const { arranque, error } = await errorDesde("ios", { id: "com.vicino.mx", version: "1.1", build: "6" });
  assert.deepEqual([error.environment, error.release, error.dist], ["ios-production", "com.vicino.mx@1.1+6", "6"]);
  // Sin version escrita a mano, el SDK nativo usa la suya tambien en los cierres de la app.
  assert.deepEqual([arranque.release, arranque.dist], [undefined, undefined]);
});

test("un telefono que no ha actualizado llega con la version que tiene, no con la ultima", async () => {
  const { error } = await errorDesde("android", { id: "com.vicino.mx", version: "1.8", build: "9" });
  assert.deepEqual([error.environment, error.release, error.dist], ["android-production", "com.vicino.mx@1.8+9", "9"]);
});
