/**
 * El punto ciego de la app nativa: alli instrumentation-client.ts no inicia
 * @sentry/nextjs (para no contar dos veces) y quien reporta es
 * @sentry/capacitor con @sentry/react 10.43, otra copia de @sentry/core. Un
 * captureException de @sentry/nextjs en la app no tiene cliente y el evento se
 * pierde sin avisar. Asi se perdian los reportes a mano de push, permisos,
 * cuentas (modulo:cuentas: 0 issues en 90 dias), cierre de sesion, subidas,
 * MapKit y el error global.
 *
 * Estas pruebas montan la app como la monta instrumentation-client.ts: el SDK
 * React 10.43 REAL, iniciado por crearInicializadorSentry con un
 * @sentry/capacitor sin puente y un transporte que solo guarda los sobres.
 * Nada sale a la red.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { WEB, cargarReal, sentryEspia } from "../pruebas/cargar-real";
import { crearInicializadorSentry } from "./sentry-nativo";

type Modulos = Awaited<ReturnType<Parameters<typeof crearInicializadorSentry>[0]>>;
type OpcionesNativas = Parameters<Modulos[0]["init"]>[0];
type Sobre = [unknown, Array<[{ type: string }, Record<string, unknown>]>];
type Reportar = typeof import("./reportar");

interface EventoEnviado {
  level?: string;
  message?: unknown;
  tags?: Record<string, unknown>;
  contexts?: Record<string, unknown>;
  request?: { url?: string };
}

const requerir = createRequire(import.meta.url);
const react = requerir("@sentry/react") as Modulos[1];
const sobres: Sobre[] = [];

/** @sentry/capacitor sin puente nativo: le pasa al SDK React las opciones con un transporte que solo guarda. */
const capacitorFalso = {
  init: (opciones: OpcionesNativas, alIniciar: (final: object) => void) => {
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

const ventanaPrevia = Object.getOwnPropertyDescriptor(globalThis, "window");

before(async () => {
  // La app en Android. @sentry/nextjs queda sin cliente, como alli.
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { Capacitor: { getPlatform: () => "android", isNativePlatform: () => true } },
  });
  // Lo que hace instrumentation-client.ts al arrancar la app.
  const arranque = crearInicializadorSentry(async () => [capacitorFalso as unknown as Modulos[0], react]);
  assert.equal((await arranque.init()).state, "ready");
  // Lo que pondria HttpContext en el WebView: la URL de la pagina, con su busqueda.
  react.addEventProcessor((evento) => ({ ...evento, request: { url: "https://localhost/mapa?lat=19.0414&lng=-98.2063" } }));
});

after(async () => {
  await react.close(1_000);
  if (ventanaPrevia) Object.defineProperty(globalThis, "window", ventanaPrevia);
  else Reflect.deleteProperty(globalThis, "window");
});

beforeEach(() => {
  sobres.length = 0;
});

/** Los eventos que el SDK de la app mando, cuando ya termino lo que estaba en curso. */
async function eventosDeLaApp(): Promise<EventoEnviado[]> {
  // El reporte espera al arranque del SDK de la app: se deja correr esa cadena.
  await new Promise((listo) => setTimeout(listo, 20));
  await react.flush(2_000);
  return sobres
    .flatMap((sobre) => sobre[1])
    .filter(([cabecera]) => cabecera.type === "event")
    .map(([, evento]) => evento as EventoEnviado);
}

/** Lo que puertos.ts usa para cambiar de cuenta. Aqui no se toca: solo se reporta. */
const SIN_CABLES_DE_CUENTAS = {
  "@sentry/capacitor": capacitorFalso,
  "@/lib/supabase/client": { createClient: () => ({}) },
  "@/lib/auth/con-tope": { conTope: (promesa: unknown) => promesa },
  "./boveda": {},
  "./cambio-en-curso": {},
  "./sesion-aislada": {},
};

test("en la app, reportarCuentas llega a Sentry, saneado (sitio de llamada real)", async () => {
  const puertos = await cargarReal<{ reportarCuentas: (paso: string, error: unknown, nivel?: "warning" | "error") => void }>(
    "lib/cuentas/puertos.ts",
    { stubs: SIN_CABLES_DE_CUENTAS },
  );
  puertos.reportarCuentas("sintetico", Object.assign(new Error("sintetico-cuentas"), { status: 401 }), "warning");

  const eventos = await eventosDeLaApp();
  assert.equal(eventos.length, 1, "el reporte de cuentas no llego al SDK de la app");
  const [evento] = eventos;
  assert.equal(evento?.level, "warning");
  assert.deepEqual(evento?.tags, { modulo: "cuentas", paso: "sintetico" });
  assert.deepEqual(evento?.contexts?.auth, { status: 401 });
  // El mismo beforeSend que la web: la URL sin su busqueda.
  assert.equal(evento?.request?.url, "https://localhost/mapa");
});

test("en la app, reportarMensaje llega con su nivel y sus etiquetas, y el ruido conocido sigue fuera", async () => {
  const { reportarError, reportarMensaje } = await cargarReal<Reportar>("lib/observability/reportar.ts", {
    stubs: { "@sentry/capacitor": capacitorFalso },
  });
  reportarMensaje("sintetico-mensaje", { level: "info", tags: { hook: "usePushNotifications", platform: "android" } });
  reportarError(new Error("ResizeObserver loop completed with undelivered notifications."));

  const eventos = await eventosDeLaApp();
  assert.equal(eventos.length, 1, "llega el mensaje y el ruido no");
  const [evento] = eventos;
  assert.ok(JSON.stringify(evento).includes("sintetico-mensaje"));
  assert.equal(evento?.level, "info");
  assert.deepEqual(evento?.tags, { hook: "usePushNotifications", platform: "android" });
});

test("en la app, reportar usa la misma copia del SDK que arranco la app", async () => {
  // En el paquete de Next, instrumentation-client.ts y reportar.ts comparten un
  // solo @sentry/react. Aqui tiene que ser igual: si sdkDeLaApp diera otra copia
  // (la ESM junto a la CJS) o ninguna (un import() que no resuelve), las pruebas
  // de arriba dependerian del entorno. Con el import() nativo, en Node 24 llegaba
  // la copia ESM y en el Node 22 de CI no llegaba ningun evento.
  const nativo = await cargarReal<Pick<typeof import("./sentry-nativo"), "sdkDeLaApp">>(
    "lib/observability/sentry-nativo.ts",
    { stubs: { "@sentry/capacitor": capacitorFalso } },
  );
  const sdk = await nativo.sdkDeLaApp();
  assert.ok(sdk, "el SDK de la app no arranco");
  assert.equal(sdk.captureException, react.captureException, "sdkDeLaApp devolvio otra copia de @sentry/react");
});

test("con @sentry/nextjs iniciado (web, servidor) reporta con el y no toca el SDK de la app", async () => {
  const web = { ...sentryEspia(), getClient: () => ({}) };
  const { reportarError, reportarMensaje } = await cargarReal<Reportar>("lib/observability/reportar.ts", {
    stubs: { "@sentry/nextjs": web, "@sentry/capacitor": capacitorFalso },
  });
  const error = new Error("sintetico-web");
  reportarError(error, { tags: { action: "avatar_upload" } });
  reportarMensaje("[MapKit] sintetico", { level: "warning", tags: { mapkit: "true" } });

  assert.deepEqual(web.captureException.llamadas, [[error, { tags: { action: "avatar_upload" } }]]);
  assert.deepEqual(web.captureMessage.llamadas, [["[MapKit] sintetico", { level: "warning", tags: { mapkit: "true" } }]]);
  assert.equal((await eventosDeLaApp()).length, 0);
});

/** Archivos .ts y .tsx de la app, sin pruebas. */
function archivosDeCodigo(carpeta: string): string[] {
  return readdirSync(carpeta, { withFileTypes: true }).flatMap((entrada) => {
    const ruta = path.join(carpeta, entrada.name);
    if (entrada.isDirectory()) return entrada.name === "node_modules" ? [] : archivosDeCodigo(ruta);
    return /\.tsx?$/.test(entrada.name) && !/\.test\.tsx?$/.test(entrada.name) ? [ruta] : [];
  });
}

/** "use client" como primera sentencia, con o sin comentarios antes. */
const USE_CLIENT = /^(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*["']use client["']/;

/**
 * Que el punto ciego no vuelva. Cuenta como cliente lo que lleva "use client" y
 * lo que vive en hooks/. Lo de servidor (rutas, acciones, paginas de servidor)
 * sigue con @sentry/nextjs, que alli si tiene cliente.
 */
test("ningun modulo de cliente reporta con captureException o captureMessage de @sentry/nextjs", () => {
  const malos = ["app", "components", "hooks", "lib"]
    .flatMap((carpeta) => archivosDeCodigo(path.join(WEB, carpeta)))
    .filter((archivo) => {
      const texto = readFileSync(archivo, "utf8");
      const relativo = path.relative(WEB, archivo).replaceAll("\\", "/");
      const esCliente = USE_CLIENT.test(texto) || relativo.startsWith("hooks/");
      return esCliente && /from\s+["']@sentry\/nextjs["']/.test(texto) && /\b(captureException|captureMessage)\s*\(/.test(texto);
    })
    .map((archivo) => path.relative(WEB, archivo).replaceAll("\\", "/"))
    .sort();
  assert.deepEqual(malos, [], "en codigo de cliente, usar reportarError o reportarMensaje (lib/observability/reportar)");
});
