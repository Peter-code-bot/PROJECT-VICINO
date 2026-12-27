/**
 * «Cerrar sesión» en «Antes de empezar».
 *
 * Usaba la acción del servidor, que no ve las cuentas guardadas en el teléfono:
 * mandaba siempre a /login y, si el cierre fallaba, no decía nada.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { crearCookiesFalsas } from "../../../lib/cuentas/pruebas-entorno";
import { cargarReal, espia } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente } from "../../../lib/pruebas/pintar-cliente";

async function montar(salir: () => Promise<{ error?: string }>, olvidarDesvios = async () => {}) {
  const pintor = pintorDeCliente();
  const avisos = espia<[string]>();
  const { CerrarSesion } = await cargarReal<{ CerrarSesion: (props: { userId: string }) => unknown }>("app/(auth)/confirmar-cuenta/cerrar-sesion.tsx", {
    stubs: {
      react: pintor.react,
      sonner: { toast: { error: avisos } },
      "@/hooks/use-logout": { useLogout: () => salir },
      "./acciones": { olvidarDesvios },
    },
  });
  return { avisos, pantalla: pintor.montar(CerrarSesion, { userId: "b" }) };
}

test("mientras cierra no se puede tocar dos veces", async () => {
  let terminar!: (resultado: { error?: string }) => void;
  let cierres = 0;
  const { avisos, pantalla } = await montar(() => {
    cierres += 1;
    return new Promise((listo) => { terminar = listo; });
  });
  const cerrando = pantalla.tocar("Cerrar sesión");
  assert.deepEqual(pantalla.botones(), ["Cerrando sesión…"]);
  await assert.rejects(pantalla.tocar("Cerrando sesión…"), /desactivado/);
  await new Promise(setImmediate);
  terminar({});
  await cerrando;
  assert.equal(cierres, 1);
  assert.deepEqual(avisos.llamadas, []);
});

test("si no se pudo cerrar, lo dice y se puede repetir", async () => {
  const resultados = [{ error: "No se pudo cerrar tu sesión." }, {}];
  const { avisos, pantalla } = await montar(async () => resultados.shift()!);
  await pantalla.tocar("Cerrar sesión");
  assert.deepEqual(avisos.llamadas, [["No se pudo cerrar tu sesión."]]);
  await pantalla.tocar("Cerrar sesión");
  assert.equal(resultados.length, 0);
});

test("antes de cerrar se olvidan los desvíos: sin eso, la otra cuenta queda saltando entre dos pantallas", async () => {
  const pasos: string[] = [];
  const { pantalla } = await montar(async () => { pasos.push("cerrar"); return {}; }, async () => { pasos.push("olvidar"); });
  await pantalla.tocar("Cerrar sesión");
  assert.deepEqual(pasos, ["olvidar", "cerrar"]);
});

/** Con el cierre real: solo se cambian Next, Supabase y las cuentas guardadas. Dice por dónde salió. */
async function cerrarDeVerdad({ sinRed = false, otra = true, cierra = true, abre = true, conCookie = true } = {}) {
  const salidas: string[] = [];
  const router = {
    push: (ruta: string) => { salidas.push(`push ${ruta}`); },
    replace: (ruta: string) => { salidas.push(`replace ${ruta}`); },
    refresh: () => { salidas.push("refresh"); },
  };
  const sinDesvios = async () => { if (sinRed) throw new TypeError("Failed to fetch"); };
  const cuenta = { userId: "a", nombre: "Ana", username: null, email: "a@x.invalid" };
  const quitadas = new Set<string>();
  const pintor = pintorDeCliente();
  const avisos = espia<[string]>();
  const { CerrarSesion } = await cargarReal<{ CerrarSesion: (props: { userId: string }) => unknown }>("app/(auth)/confirmar-cuenta/cerrar-sesion.tsx", {
    stubs: {
      react: pintor.react,
      sonner: { toast: { error: avisos } },
      "./acciones": { olvidarDesvios: sinDesvios },
      "next/navigation": { useRouter: () => router },
      "@/lib/observability/reportar": { reportarError() {} },
      "@/lib/supabase/client": {
        createClient: () => ({
          auth: {
            getSession: async () => ({ data: { session: conCookie ? { user: { id: "b" } } : null }, error: null }),
            signOut: async () => ({ error: cierra ? null : new Error("sin red") }),
          },
        }),
      },
      "@/lib/cuentas/boveda": {
        buscarCuenta: () => null,
        cuentaMasReciente: () => (otra ? cuenta : null),
        cuentasDormidas: () => [],
        quitarCuenta: (id: string) => quitadas.add(id),
        vaciarBoveda() {},
      },
      "@/lib/cuentas/cambio-en-curso": { marcarCambioEnCurso() {}, desmarcarCambioEnCurso() {} },
      "@/lib/cuentas/cambio": {
        nombreVisible: () => "Ana",
        aplicarCuenta: async () => (abre ? { ok: true, userId: "a", nombre: "Ana" } : { ok: false, motivo: "sin_sesion", mensaje: "La sesión de Ana venció." }),
      },
      "@/lib/cuentas/puertos": { puertoCambioReal: () => ({ soltarTokenPush: async () => {} }), revocarCuentaGuardada: async () => ({ ok: true }) },
      "@/lib/chat/pista-de-cuenta": { borrarPistasDeCuenta() {} },
      "@/lib/push/registro": { pedirRegistroPush() {} },
    },
    globales: { document: crearCookiesFalsas(conCookie ? "sb-prueba-auth-token=x" : ""), window: { location: { replace: (ruta: string) => { salidas.push(`carga completa ${ruta}`); } } } },
  });
  const pantalla = pintor.montar(CerrarSesion, { userId: "b" });
  await pantalla.tocar("Cerrar sesión");
  await new Promise((seguir) => setTimeout(seguir, 80));
  return { salidas, avisos: avisos.llamadas.flat(), botones: pantalla.botones(), quitadas: [...quitadas] };
}

test("si la cookie ya no está, cierra la cuenta que enseña la pantalla", async () => {
  const { salidas, quitadas } = await cerrarDeVerdad({ conCookie: false, otra: false });
  assert.deepEqual(quitadas, ["b"]);
  assert.deepEqual(salidas, ["push /login", "refresh"]);
});

test("si no se pudieron olvidar los desvíos, la otra cuenta entra con una carga completa y nada navega por dentro", async () => {
  const { salidas, avisos } = await cerrarDeVerdad({ sinRed: true });
  assert.deepEqual(salidas, ["carga completa /perfil"]);
  assert.deepEqual(avisos, []);
});

test("si se olvidaron, regresa a la otra cuenta sin recargar", async () => {
  assert.deepEqual((await cerrarDeVerdad()).salidas, ["refresh", "replace /perfil"]);
});

test("sin otra cuenta que abrir, va a entrar y conserva su aviso aunque no se olvidaran", async () => {
  assert.deepEqual((await cerrarDeVerdad({ sinRed: true, otra: false })).salidas, ["push /login", "refresh"]);
  const vencida = await cerrarDeVerdad({ sinRed: true, abre: false });
  assert.deepEqual(vencida.salidas, ["push /login", "refresh"]);
  assert.deepEqual(vencida.avisos, ["La sesión de Ana venció."]);
});

test("si no cerró, no va a ninguna parte aunque no se olvidaran", async () => {
  const { salidas, avisos, botones } = await cerrarDeVerdad({ sinRed: true, cierra: false });
  assert.deepEqual(salidas, []);
  assert.equal(avisos.length, 1);
  assert.deepEqual(botones, ["Cerrar sesión"]);
});
