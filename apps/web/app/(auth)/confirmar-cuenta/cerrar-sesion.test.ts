/**
 * «Cerrar sesión» en «Antes de empezar».
 *
 * Usaba la acción del servidor, que no ve las cuentas guardadas en el teléfono:
 * mandaba siempre a /login y, si el cierre fallaba, no decía nada.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal, espia } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente } from "../../../lib/pruebas/pintar-cliente";

async function montar(salir: () => Promise<{ error?: string }>, olvidarDesvios = async () => {}) {
  const pintor = pintorDeCliente();
  const avisos = espia<[string]>();
  const { CerrarSesion } = await cargarReal<{ CerrarSesion: () => unknown }>("app/(auth)/confirmar-cuenta/cerrar-sesion.tsx", {
    stubs: {
      react: pintor.react,
      sonner: { toast: { error: avisos } },
      "@/hooks/use-logout": { useLogout: () => salir },
      "./acciones": { olvidarDesvios },
    },
  });
  return { avisos, pantalla: pintor.montar(CerrarSesion, {}) };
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

test("si no se pudieron olvidar los desvíos, cierra igual", async () => {
  let cierres = 0;
  const { avisos, pantalla } = await montar(async () => { cierres += 1; return {}; }, async () => { throw new TypeError("Failed to fetch"); });
  await pantalla.tocar("Cerrar sesión");
  assert.equal(cierres, 1);
  assert.deepEqual(avisos.llamadas, []);
});
