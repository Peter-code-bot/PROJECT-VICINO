/**
 * El token de push que llega sin sesion (CAPACITOR-B).
 *
 * Firebase crea el token por su cuenta la primera vez que se abre la app, antes
 * de que nadie entre, y el plugin de Android lo entrega por el mismo evento que
 * el que si pedimos (MessagingService.onNewToken). No hay donde guardarlo
 * (fcm_token vive en profiles) y no se pierde nada: al entrar, el hook registra
 * el telefono y el token vuelve a llegar. Eso es lo que se prueba aqui, con el
 * hook real y el telefono de mentira.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal, espia } from "../lib/pruebas/cargar-real";
import { EVENTO_PUSH_REGISTRAR } from "../lib/push/registro";

type Lectura = { data: { session: { user: { id: string } } | null }; error: Error | null };

const SIN_SESION: Lectura = { data: { session: null }, error: null };
const conSesion = (id: string): Lectura => ({ data: { session: { user: { id } } }, error: null });
const unTurno = () => new Promise((seguir) => setImmediate(seguir));

/** Un Android con el permiso concedido y la app recien abierta. */
async function abrirApp(leerSesion: () => Lectura, guardado: object = { data: [{ id: "u1" }], error: null }) {
  const reportarError = espia<[unknown, Record<string, unknown>?]>();
  const reportarMensaje = espia();
  const guardados: Array<{ token: unknown; perfil: string }> = [];
  const ventana = new EventTarget();
  let entregarToken: (token: { value: string }) => Promise<void> = async () => assert.fail("el hook no escucha el token");
  const listener = { remove: async () => {} };

  const { usePushNotifications: montar } = await cargarReal<{ usePushNotifications: () => void }>("hooks/usePushNotifications.ts", {
    stubs: {
      react: { useRef: (current: unknown) => ({ current }), useEffect: (efecto: () => void) => { efecto(); } },
      "next/navigation": { useRouter: () => ({}) },
      sonner: { toast: () => {} },
      "@capacitor/core": { Capacitor: { isNativePlatform: () => true, getPlatform: () => "android" } },
      "@capacitor/app": { App: { addListener: async () => listener } },
      "@capacitor/push-notifications": {
        PushNotifications: {
          checkPermissions: async () => ({ receive: "granted" }),
          createChannel: async () => {},
          register: async () => { void entregarToken({ value: "token-pedido" }); },
          addListener: async (evento: string, oyente: typeof entregarToken) => {
            if (evento === "registration") entregarToken = oyente;
            return listener;
          },
        },
      },
      "@/lib/supabase/client": {
        createClient: () => ({
          auth: {
            getSession: async () => leerSesion(),
            onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
          },
          from: () => ({
            update: ({ fcm_token }: { fcm_token: unknown }) => ({
              eq: (_columna: string, perfil: string) => ({
                select: async () => { guardados.push({ token: fcm_token, perfil }); return guardado; },
              }),
            }),
          }),
        }),
      },
      "@/lib/observability/reportar": { reportarError, reportarMensaje },
    },
    // Los reintentos esperan un segundo cada uno: aqui, un turno.
    globales: { window: ventana, setTimeout: (seguir: () => void) => setImmediate(seguir), console: { log() {}, error() {} } },
  });
  montar();
  for (let i = 0; i < 10; i++) await unTurno();
  return {
    reportarError, reportarMensaje, guardados, ventana,
    entregarToken: (value: string) => entregarToken({ value }),
  };
}

test("sin sesion el token se descarta sin avisar, y al entrar el telefono queda guardado", async () => {
  let lectura = SIN_SESION;
  const app = await abrirApp(() => lectura);

  await app.entregarToken("token-de-firebase");
  assert.deepEqual(app.guardados, []);
  assert.deepEqual(app.reportarMensaje.llamadas, []);
  assert.deepEqual(app.reportarError.llamadas, []);

  lectura = conSesion("u1");
  app.ventana.dispatchEvent(new Event(EVENTO_PUSH_REGISTRAR));
  for (let i = 0; i < 10; i++) await unTurno();
  assert.deepEqual(app.guardados, [{ token: "token-pedido", perfil: "u1" }]);
});

test("si la sesion no se pudo leer, se avisa con la causa: la persona puede estar dentro", async () => {
  const causa = new Error("Failed to fetch");
  const app = await abrirApp(() => ({ data: { session: null }, error: causa }));

  await app.entregarToken("token-de-firebase");
  assert.deepEqual(app.guardados, []);
  assert.equal(app.reportarError.llamadas.length, 1);
  const [error, pista] = app.reportarError.llamadas[0] ?? [];
  assert.equal(error, causa);
  assert.equal(pista?.level, "warning");
});

test("si la base rechaza el token, se sigue reportando como error", async () => {
  const rechazo = Object.assign(new Error("permission denied"), { code: "42501", details: null, hint: null });
  const app = await abrirApp(() => conSesion("u1"), { data: null, error: rechazo });

  // El del arranque ya fallo sus tres intentos; este es otro token.
  const antes = app.reportarError.llamadas.length;
  await app.entregarToken("token-nuevo");
  assert.equal(app.reportarError.llamadas.length, antes + 1);
  const [error, pista] = app.reportarError.llamadas.at(-1) ?? [];
  assert.equal(error, rechazo);
  assert.equal(pista?.level, undefined);
});
