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
import { buscarCuenta, guardarCuenta } from "../lib/cuentas/boveda";
import { instalarWindowFalso } from "../lib/cuentas/pruebas-entorno";
import { cargarReal, espia, sentryEspia } from "../lib/pruebas/cargar-real";

const LUPE = "00000000-0000-4000-8000-00000000000a";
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
    },
  });
  const resultado = await modulo.useLogout(LUPE)();
  return { resultado, rutas, avisos: avisos.llamadas.flat(), cerradas, guardada: buscarCuenta(LUPE) };
}

test("sin la cookie cierra con la sesión guardada, y la cuenta no queda en la lista de /login", async () => {
  assert.deepEqual(await cerrar({ cookie: SIN_SESION }), { resultado: {}, rutas: ["/login"], avisos: [], cerradas: ["refresco"], guardada: null });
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
  const { resultado, rutas, cerradas, guardada } = await cerrar({ cookie: SESION, cierre: new AuthRetryableFetchError("x", 0) });
  assert.match(resultado.error ?? "", /No se pudo cerrar tu sesión/);
  assert.deepEqual([rutas, cerradas, guardada], [[], [], null]);
});
