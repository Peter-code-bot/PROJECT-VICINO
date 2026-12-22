/**
 * Lo que useOptimisticMutation le entrega a la pantalla cuando algo sale mal.
 *
 * Varias pantallas pintan tal cual el texto que reciben en onError. Si la
 * llamada se corta, ese texto era el del navegador, en ingles.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { MENSAJE_SIN_RESPUESTA } from "../lib/sin-lanzar";
import { cargarReal } from "../lib/pruebas/cargar-real";
import { pintorDeCliente } from "../lib/pruebas/pintar-cliente";

async function probar(accion: () => Promise<unknown>) {
  const pasos: string[] = [];
  const pintor = pintorDeCliente();
  const { useOptimisticMutation } = await cargarReal<typeof import("./use-optimistic-mutation")>(
    "hooks/use-optimistic-mutation.ts",
    { stubs: { react: pintor.react } },
  );
  function Pantalla() {
    return useOptimisticMutation(accion, {
      onMutate: () => {
        pasos.push("pinta");
        return () => pasos.push("deshace");
      },
      onSuccess: () => pasos.push("sale bien"),
      onError: (error) => pasos.push(error instanceof Error ? error.message : "sin texto"),
    });
  }
  const pintada = pintor.montar(Pantalla, undefined);
  const leer = () => pintada.arbol() as ReturnType<typeof Pantalla>;
  await leer().mutate(undefined);
  return { pasos, error: leer().error };
}

for (const [caso, error] of [
  ["se corta", new TypeError("Failed to fetch")],
  ["la rompe el servidor", new Error("An error occurred in the Server Components render.")],
] as const) {
  test(`si la llamada ${caso}, se deshace el cambio y el aviso no es el texto en ingles`, async () => {
    const resultado = await probar(() => Promise.reject(error));
    assert.deepEqual(resultado, { pasos: ["pinta", "deshace", MENSAJE_SIN_RESPUESTA], error: MENSAJE_SIN_RESPUESTA });
  });
}

test("el motivo que contesta el servidor llega tal cual", async () => {
  const motivo = "Ya hay 3 publicaciones fijadas.";
  assert.deepEqual(await probar(async () => ({ error: motivo })), { pasos: ["pinta", "deshace", motivo], error: motivo });
});

test("si sale bien, no se deshace nada", async () => {
  assert.deepEqual(await probar(async () => ({ success: true })), { pasos: ["pinta", "sale bien"], error: null });
});
