/**
 * El cierre de sesion + Sentry, con los cables de verdad: `reportar` de
 * cierre.ts se vuelve un evento de Sentry en hooks/use-logout.ts. Salir de
 * todas con dormidas que no se pudieron revocar deja un `warning` por cada una,
 * con el paso en etiquetas y el status de auth en contexto: ni su id, ni nada
 * en `extra`.
 *
 * Se carga el hook real con cargarReal y solo se cambian las fronteras: Next,
 * sonner, Sentry (un espia), el cliente de Supabase con cookie, los puertos
 * reales de lib/cuentas (la revocacion contesta "red") y el registro de push.
 * La boveda es la real sobre un window falso.
 */
import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { AuthRetryableFetchError } from "@supabase/supabase-js";
import { cargarReal, sentryEspia } from "../pruebas/cargar-real";
import { guardarCuenta, leerCuentas, type Cuenta } from "./boveda";
import { instalarWindowFalso } from "./pruebas-entorno";

const A = "00000000-0000-4000-8000-00000000000a"; // la activa
const B = "00000000-0000-4000-8000-00000000000b"; // dormidas
const C = "00000000-0000-4000-8000-00000000000c";

function cuenta(userId: string, nombre: string, ultimoUso: number): Cuenta {
  return { userId, email: `${nombre.toLowerCase()}@x`, nombre, username: null, foto: null, accessToken: `a-${nombre}`, refreshToken: `r-${nombre}`, ultimoUso };
}

type Salir = (opciones?: { todas?: boolean }) => Promise<{ error?: string }>;

afterEach(() => {
  delete (globalThis as { window?: unknown }).window;
});

test("salir de todas: cada dormida que no se pudo revocar deja un warning sin su id y sin extra", async () => {
  instalarWindowFalso();
  guardarCuenta(cuenta(A, "Pedro", 300), 300);
  guardarCuenta(cuenta(B, "Tienda", 200), 200);
  guardarCuenta(cuenta(C, "Vieja", 100), 100);
  // getClient: reportarError (lib/observability/reportar) solo usa @sentry/nextjs si tiene cliente.
  const sentry = { ...sentryEspia(), getClient: () => ({}) };
  const sinRed = new AuthRetryableFetchError("sin red", 0);
  const { useLogout } = await cargarReal<{ useLogout: (cuenta: string) => Salir }>("hooks/use-logout.ts", {
    globales: { document: { cookie: "sb-prueba-auth-token=x" } },
    stubs: {
      "next/navigation": { useRouter: () => ({ push() {}, refresh() {} }) },
      sonner: { toast: { error() {} } },
      "@sentry/nextjs": sentry,
      "@/lib/supabase/client": {
        createClient: () => ({
          auth: {
            getSession: async () => ({ data: { session: { user: { id: A } } }, error: null }),
            signOut: async () => ({ error: null }),
          },
        }),
      },
      "@/lib/cuentas/puertos": {
        puertoCambioReal: () => ({ soltarTokenPush: async () => {} }),
        revocarCuentaGuardada: async () => ({ ok: false, clase: "red", error: sinRed }),
      },
      "@/lib/push/registro": { pedirRegistroPush() {} },
    },
  });

  const resultado = await useLogout(A)({ todas: true });

  // No se cerro nada: la persona ve el aviso de red y las cuentas siguen ahi.
  assert.match(resultado.error ?? "", /No se pudo salir de Tienda, Vieja/);
  assert.equal(leerCuentas().length, 3);
  // Un warning por dormida: el paso en etiquetas y el status de auth en contexto. Nada mas.
  const evento = [sinRed, { level: "warning", tags: { hook: "useLogout", step: "revocar_dormida" }, contexts: { auth: { status: 0 } } }];
  assert.deepEqual(sentry.captureException.llamadas, [evento, evento]);
  const opciones = JSON.stringify(sentry.captureException.llamadas.map(([, o]) => o));
  for (const id of [A, B, C]) assert.ok(!opciones.includes(id), `el evento lleva ${id}`);
});
