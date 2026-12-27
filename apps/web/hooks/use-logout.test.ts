/**
 * «Cerrar sesión» con los cables de verdad y sin la cookie: el proxy la borró
 * porque Auth no la pudo renovar, y la pantalla sigue pintada con la cuenta.
 *
 * El cierre, la lista guardada y la lectura de la cookie son los reales. Se
 * sustituyen Next, sonner, Sentry, Supabase y el cliente aislado.
 */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { AuthRetryableFetchError } from "@supabase/supabase-js";
import { hayCookieDeSesion } from "../lib/auth/cookie-de-sesion";
import { buscarCuenta, guardarCuenta, leerCuentas, quitarCuenta } from "../lib/cuentas/boveda";
import { crearCookiesFalsas, instalarWindowFalso } from "../lib/cuentas/pruebas-entorno";
import { cargarReal, espia, sentryEspia } from "../lib/pruebas/cargar-real";

const LUPE = "00000000-0000-4000-8000-00000000000a";
const TIENDA = "00000000-0000-4000-8000-00000000000b";
const SESION = "sb-proyecto-auth-token.0=base64-eyJ; vicino_radio=5";
const SIN_SESION = "sb-proyecto-auth-token-code-verifier=abc; sb-proyecto-auth-token=; vicino_radio=5";

afterEach(() => {
  delete (globalThis as { window?: unknown }).window;
});

interface Opciones {
  cookie: string;
  copia?: object;
  cierre?: AuthRetryableFetchError | null;
  /** auth-js la borra al cerrar si no puede renovarla. */
  seVaAlCerrar?: boolean;
}

async function cerrar({ cookie, copia = { ok: true }, cierre = null, seVaAlCerrar = false }: Opciones) {
  instalarWindowFalso();
  guardarCuenta({ userId: LUPE, email: "lupe@example.invalid", nombre: "Lupe", username: null, foto: null, accessToken: "acceso", refreshToken: "refresco" }, 100);
  const rutas: string[] = [];
  const avisos = espia<[string]>();
  const cerradas: string[] = [];
  const haySesion = cookie === SESION;
  const documento = { cookie };
  let limpiezas = 0;
  const modulo = await cargarReal<{ useLogout: (cuenta: string) => () => Promise<{ error?: string }> }>("hooks/use-logout.ts", {
    globales: { document: documento },
    stubs: {
      "next/navigation": { useRouter: () => ({ push: (ruta: string) => rutas.push(ruta), refresh() {} }) },
      sonner: { toast: { error: avisos } },
      "@sentry/nextjs": { ...sentryEspia(), getClient: () => ({}) },
      "@/lib/supabase/client": {
        createClient: () => ({
          auth: {
            getSession: async () => ({ data: { session: haySesion ? { user: { id: LUPE } } : null }, error: null }),
            signOut: async () => {
              if (seVaAlCerrar) documento.cookie = SIN_SESION;
              return { error: cierre };
            },
          },
        }),
      },
      "@/lib/cuentas/puertos": {
        puertoCambioReal: () => ({ soltarTokenPush: async () => {} }),
        revocarCuentaGuardada: async () => ({ ok: true }),
        cerrarCuentaGuardada: async (cuenta: { refreshToken: string }) => {
          cerradas.push(cuenta.refreshToken);
          return copia;
        },
      },
      "@/lib/push/registro": { pedirRegistroPush() {} },
      // Qué borra lo prueba lib/auth/limpiar-al-salir.test.ts; aquí, cuándo.
      "@/lib/auth/limpiar-al-salir": { limpiarAlSalir: () => { limpiezas += 1; } },
    },
  });
  const resultado = await modulo.useLogout(LUPE)();
  return { resultado, rutas, avisos: avisos.llamadas.flat(), cerradas, guardada: buscarCuenta(LUPE), limpiezas };
}

test("sin la cookie cierra con la sesión guardada, y la cuenta no queda en la lista de /login", async () => {
  assert.deepEqual(await cerrar({ cookie: SIN_SESION }), { resultado: {}, rutas: ["/login"], avisos: [], cerradas: ["refresco"], guardada: null, limpiezas: 1 });
});

test("si tampoco se pudo cerrar así, sale igual de este dispositivo y se dice que faltan los demás", async () => {
  const { rutas, avisos, guardada } = await cerrar({ cookie: SIN_SESION, copia: { ok: false, clase: "red", error: new AuthRetryableFetchError("x", 0) } });
  assert.deepEqual(rutas, ["/login"]);
  assert.equal(avisos.length, 1);
  assert.match(avisos[0] ?? "", /^Saliste en este dispositivo, pero no pudimos cerrar/);
  assert.equal(guardada, null);
});

test("si la cookie se pierde al cerrar, la persona ya está fuera: se cierra con la sesión guardada", async () => {
  const { resultado, rutas, cerradas, guardada } = await cerrar({ cookie: SESION, cierre: new AuthRetryableFetchError("x", 0), seVaAlCerrar: true });
  assert.deepEqual([resultado, rutas, cerradas, guardada], [{}, ["/login"], ["refresco"], null]);
});

test("con la cookie y un error al cerrar, la persona sigue dentro y se le dice", async () => {
  const { resultado, rutas, cerradas, guardada, limpiezas } = await cerrar({ cookie: SESION, cierre: new AuthRetryableFetchError("x", 0) });
  assert.match(resultado.error ?? "", /No se pudo cerrar tu sesión/);
  assert.equal(limpiezas, 0, "sigue dentro: su zona y sus búsquedas se quedan");
  assert.deepEqual([rutas, cerradas, guardada], [[], [], null]);
});

/**
 * «Salir de todas», y Auth rechaza la renovación de la que está abierta mientras se cierra la
 * otra. Con el proveedor de sesión de verdad: es quien recarga en /login si la sesión se va
 * sin que nadie la esté cerrando. Sin `otra`, se pierde así: nadie tocó salir.
 */
async function salirDeTodasPerdiendoLaSesion(tictac: (ms: number) => void, otra: object | null) {
  const recargas: string[] = [];
  const rutas: string[] = [];
  const avisos = espia<[string]>();
  const cerradas: string[] = [];
  const documento = Object.assign(crearCookiesFalsas(SESION), { visibilityState: "visible", addEventListener() {} });
  let avisar: (evento: string, sesion: null) => void = () => undefined;
  let alPedirla: () => void = () => undefined;
  let contestar: (resultado: object) => void = () => undefined;
  const pedida = new Promise<void>((listo) => { alPedirla = listo; });

  Object.assign(instalarWindowFalso(), { location: { pathname: "/configuracion", search: "", replace: (ruta: string) => recargas.push(ruta) } });
  for (const [userId, nombre, uso] of [[LUPE, "Lupe", 200], [TIENDA, "Tienda", 100]] as const) {
    guardarCuenta({ userId, email: `${nombre}@example.invalid`, nombre, username: null, foto: null, accessToken: `acceso-${nombre}`, refreshToken: `refresco-${nombre}` }, uso);
  }
  const opciones = {
    globales: { document: documento },
    stubs: {
      react: {
        createContext: () => ({ Provider: "proveedor" }),
        useState: (inicial: () => unknown) => [inicial()],
        useRef: (current: unknown) => ({ current }),
        useEffect: (efecto: () => unknown) => void efecto(),
      },
      "next/navigation": { useRouter: () => ({ push: (ruta: string) => rutas.push(ruta), refresh() {} }), usePathname: () => "/configuracion", useSearchParams: () => new URLSearchParams() },
      sonner: { toast: { error: avisos } },
      "@sentry/nextjs": { ...sentryEspia(), getClient: () => ({}) },
      "@/lib/session-cache": { SessionCache: class { clear() {} refreshActive() {} } },
      "@/lib/supabase/client": {
        createClient: () => ({
          auth: {
            getSession: async () => ({ data: { session: hayCookieDeSesion(documento.cookie) ? { user: { id: LUPE } } : null }, error: null }),
            onAuthStateChange: (oyente: typeof avisar) => { avisar = oyente; return { data: { subscription: {} } }; },
            signOut: async () => ({ error: null }),
          },
        }),
      },
      "@/lib/cuentas/puertos": {
        puertoCambioReal: () => ({ soltarTokenPush: async () => {} }),
        revocarCuentaGuardada: (cuenta: { userId: string }) => {
          alPedirla();
          return new Promise((listo) => { contestar = listo; }).then((resultado) => {
            if ((resultado as { ok: boolean }).ok) quitarCuenta(cuenta.userId);
            return resultado;
          });
        },
        cerrarCuentaGuardada: async (cuenta: { refreshToken: string }) => { cerradas.push(cuenta.refreshToken); return { ok: true }; },
      },
      "@/lib/push/registro": { pedirRegistroPush() {} },
    },
  };
  const { SessionDataProvider } = await cargarReal<{ SessionDataProvider: (props: object) => unknown }>("components/layout/session-data-provider.tsx", {
    ...opciones, aislarEntrada: { reales: ["@/lib/auth/acceso-invitado", "@/lib/auth/aviso-de-cierre", "@/lib/cuentas/cambio-en-curso"] },
  });
  const modulo = await cargarReal<{ useLogout: (cuenta: string) => (opciones: object) => Promise<object> }>("hooks/use-logout.ts", opciones);
  SessionDataProvider({ userId: LUPE, revision: "" });

  const saliendo = otra && modulo.useLogout(LUPE)({ todas: true });
  if (otra) await pedida;
  documento.cookie = "sb-proyecto-auth-token.0=; Max-Age=0";
  avisar("SIGNED_OUT", null);
  // Lo que espera el proveedor antes de recargar, y lo que añade si otra pestaña está cambiando.
  for (let vez = 0; vez < 6; vez += 1) {
    tictac(1_500);
    await new Promise(setImmediate);
  }
  const recargasAntesDeAcabar = [...recargas];
  if (otra) contestar(otra);
  const resultado = await saliendo;
  // Lo que lee /login para decir, o no, que la sesión se cerró.
  const cierre = /vicino_cierre=(\w+)/.exec(documento.cookie)?.[1];
  return { recargasAntesDeAcabar, resultado, rutas, avisos: avisos.llamadas.flat(), cerradas, quedan: leerCuentas().map((c) => c.userId), cierre };
}

test("si la sesión se pierde mientras «Salir de todas» cierra las demás, no se recarga a medias y no queda ninguna", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  assert.deepEqual(await salirDeTodasPerdiendoLaSesion((ms) => t.mock.timers.tick(ms), { ok: true, yaInvalida: false }), {
    recargasAntesDeAcabar: [], resultado: {}, rutas: ["/login"], avisos: [], cerradas: ["refresco-Lupe"], quedan: [], cierre: "aqui",
  });
});

test("si la sesión se cierra sola, /login lo dice y al entrar se regresa a la misma pantalla", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { recargasAntesDeAcabar, cierre } = await salirDeTodasPerdiendoLaSesion((ms) => t.mock.timers.tick(ms), null);
  assert.deepEqual([recargasAntesDeAcabar, cierre], [["/login?next=%2Fconfiguracion"], "fuera"]);
});

test("y si alguna no se pudo cerrar, sale a /login diciendo cuál: es la única que se queda en la lista", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  assert.deepEqual(await salirDeTodasPerdiendoLaSesion((ms) => t.mock.timers.tick(ms), { ok: false, clase: "red", error: new AuthRetryableFetchError("x", 0) }), {
    recargasAntesDeAcabar: [], resultado: {}, rutas: ["/login"], avisos: ["No se pudo salir de Tienda. Revisa tu conexión y toca «Quitar» en la lista."],
    cerradas: ["refresco-Lupe"], quedan: [TIENDA], cierre: "aqui",
  });
});
