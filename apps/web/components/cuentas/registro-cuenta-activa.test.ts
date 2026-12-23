/**
 * El espejo de la cuenta activa en la lista guardada, montado como lo monta el marketplace.
 *
 * La lista, la marca de cambio, el cambio de cuenta y el cierre son los de verdad. Se
 * sustituyen React, Next, sonner, Supabase y las llamadas a Auth.
 */
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { buscarCuenta, cuentaMasReciente, cuentasDormidas, guardarCuenta, quitarCuenta, vaciarBoveda, type DatosCuenta } from "../../lib/cuentas/boveda";
import { desmarcarCambioEnCurso, marcarCambioEnCurso } from "../../lib/cuentas/cambio-en-curso";
import { cerrarSesionConCuentas } from "../../lib/cuentas/cierre";
import { instalarWindowFalso, type WindowFalso } from "../../lib/cuentas/pruebas-entorno";
import { cargarReal } from "../../lib/pruebas/cargar-real";
import { cookieConSesion } from "../../lib/pruebas/cookie-con-sesion";

const LUPE = "00000000-0000-4000-8000-00000000000a";
const TIENDA = "00000000-0000-4000-8000-00000000000b";
const CON_SESION = `vicino_radio=5; ${cookieConSesion(LUPE, 2)}`;
const CON_OTRA_SESION = `vicino_radio=5; ${cookieConSesion(TIENDA, 2)}`;
const SIN_SESION = "sb-proyecto-auth-token-code-verifier=abc; sb-proyecto-auth-token=; vicino_radio=5";

/** Un token de esa sesión de Auth: dos entradas a la misma cuenta son dos sesiones. */
const acceso = (sesion: string) => `e30.${Buffer.from(JSON.stringify({ session_id: sesion })).toString("base64url")}.firma`;

function datos(userId: string, nombre: string, sesion: string): DatosCuenta {
  return { userId, email: `${nombre.toLowerCase()}@example.invalid`, nombre, username: null, foto: null, accessToken: acceso(sesion), refreshToken: `refresco-${sesion}` };
}

let ventana: WindowFalso;
beforeEach(() => {
  ventana = instalarWindowFalso();
  guardarCuenta(datos(LUPE, "Lupe", "de-antes"), 200);
  guardarCuenta(datos(TIENDA, "Tienda", "de-la-tienda"), 100);
});

/** El marketplace pintado con Lupe. */
async function montar(cookie: string) {
  const pasos: string[] = [];
  let oyente: (evento: string, sesion: object) => void = () => undefined;
  const { RegistroCuentaActiva } = await cargarReal<{ RegistroCuentaActiva: (props: object) => null }>("components/cuentas/registro-cuenta-activa.tsx", {
    globales: { document: { cookie } },
    stubs: {
      react: { useRef: (current: unknown) => ({ current }), useEffect: (efecto: () => unknown) => void efecto() },
      "next/navigation": { useRouter: () => ({ refresh: () => pasos.push("refresca") }) },
      sonner: { toast: { error: (texto: string) => pasos.push(`aviso de error: ${texto}`) } },
      "@/lib/supabase/client": {
        createClient: () => ({ auth: { onAuthStateChange: (alCambiar: typeof oyente) => { oyente = alCambiar; return { data: { subscription: {} } }; } } }),
      },
      "@/lib/cuentas/puertos": {
        reportarCuentas: (paso: string) => pasos.push(`reporta ${paso}`),
        puertoCambioReal: () => ({
          candado: (_id: string, tarea: () => Promise<unknown>) => tarea(),
          probar: async ({ refreshToken }: { refreshToken: string }) => {
            pasos.push(`entra con ${refreshToken}`);
            return { ok: false, clase: "red", error: new Error("sin red") };
          },
          boveda: { buscar: buscarCuenta },
          reportar() {},
        }),
      },
      "@/lib/cuentas/sesion-aislada": { revocarSesion: async ({ refreshToken }: { refreshToken: string }) => { pasos.push(`cierra ${refreshToken}`); return { ok: true }; } },
      "@/lib/push/registro": { pedirRegistroPush() {} },
    },
  });
  RegistroCuentaActiva({ cuenta: { userId: LUPE, email: "lupe@example.invalid", nombre: "Lupe", username: null, foto: null }, renderId: "1" });
  return {
    /** Auth avisa de una sesión de Lupe, y pasa lo que eso ponga en marcha. */
    avisar: async (evento: string) => {
      oyente(evento, { user: { id: LUPE }, access_token: acceso("de-ahora"), refresh_token: "refresco-de-ahora" });
      await new Promise((seguir) => setTimeout(seguir, 5));
    },
    pasos,
  };
}

test("con su sesión en el navegador, la cuenta queda guardada con los tokens de ahora, y se cierra la sesión que reemplaza", async () => {
  const { avisar, pasos } = await montar(CON_SESION);
  await avisar("TOKEN_REFRESHED");
  assert.equal(buscarCuenta(LUPE)?.refreshToken, "refresco-de-ahora");
  assert.deepEqual(pasos, ["cierra refresco-de-antes"]);
});

test("si su sesión ya no está en el navegador, un aviso tardío de Auth no la vuelve a guardar", async () => {
  for (const evento of ["INITIAL_SESSION", "SIGNED_IN", "TOKEN_REFRESHED"]) {
    quitarCuenta(LUPE);
    const { avisar } = await montar(SIN_SESION);
    await avisar(evento);
    assert.equal(buscarCuenta(LUPE), null, evento);
  }
});

test("si en otra pestaña ya se entró con otra cuenta, el aviso tardío tampoco la devuelve a la lista", async () => {
  for (const evento of ["INITIAL_SESSION", "SIGNED_IN", "TOKEN_REFRESHED"]) {
    quitarCuenta(LUPE);
    const { avisar } = await montar(CON_OTRA_SESION);
    await avisar(evento);
    assert.equal(buscarCuenta(LUPE), null, evento);
    assert.equal(buscarCuenta(TIENDA)?.refreshToken, "refresco-de-la-tienda");
  }
});

for (const [caso, cookie] of [["sin sesión", SIN_SESION], ["con la sesión de otra cuenta", CON_OTRA_SESION]] as const) {
  test(`${caso} en el navegador, ni cambia o cierra la que había guardada`, async () => {
    const { avisar, pasos } = await montar(cookie);
    await avisar("TOKEN_REFRESHED");
    assert.equal(buscarCuenta(LUPE)?.refreshToken, "refresco-de-antes");
    assert.deepEqual(pasos, []);
  });
}

test("si la página se recarga antes de que Auth cierre la sesión, la persona sigue en su cuenta y no pasa sola a otra", async () => {
  const sinRespuesta = () => new Promise<never>(() => undefined);
  void cerrarSesionConCuentas({
    sesionActual: async () => LUPE,
    hayCookie: () => true,
    soltarTokenPush: async () => undefined,
    pedirRegistroPush() {},
    revocar: sinRespuesta, cerrarCopia: sinRespuesta, signOut: sinRespuesta, aplicar: sinRespuesta,
    boveda: { buscar: buscarCuenta, quitar: quitarCuenta, vaciar: vaciarBoveda, cuentaMasReciente, cuentasDormidas },
    marcar: marcarCambioEnCurso, desmarcar: desmarcarCambioEnCurso,
    reportar() {}, olvidarPistas() {},
  }, { cuenta: LUPE });
  await new Promise(setImmediate);
  assert.equal(ventana.sessionStorage.length, 1, "el cierre va a medias, con la marca puesta");

  const { avisar, pasos } = await montar(CON_SESION);
  await avisar("INITIAL_SESSION");
  assert.deepEqual(pasos, []);
  assert.equal(ventana.sessionStorage.length, 0);
  assert.equal(buscarCuenta(LUPE)?.refreshToken, "refresco-de-ahora", "vuelve a la lista: su sesión sigue abierta");
});
