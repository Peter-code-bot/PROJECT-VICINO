/**
 * Lo que ve la persona cuando una accion no contesta: sin red, el navegador (o
 * Next, si el servidor falla) lanza un texto en ingles, y el hook lo pasaba tal
 * cual a la pantalla.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal, espia } from "../lib/pruebas/cargar-real";
import { pintorDeCliente } from "../lib/pruebas/pintar-cliente";
import { MENSAJE_SIN_RESPUESTA } from "../lib/sin-lanzar";
import type { OptimisticMutationOpts, UseOptimisticMutationResult } from "./use-optimistic-mutation";

type Hook = <A, R>(accion: (args: A) => Promise<R>, opts?: OptimisticMutationOpts<A, R>) => UseOptimisticMutationResult<A>;

/** Corre una mutacion y da lo que queda en pantalla y lo que recibe onError. */
async function mutar(accion: () => Promise<unknown>, opts: OptimisticMutationOpts<string, unknown> = {}) {
  const pintor = pintorDeCliente();
  const { useOptimisticMutation } = await cargarReal<{ useOptimisticMutation: Hook }>("hooks/use-optimistic-mutation.ts", {
    stubs: { react: pintor.react },
  });
  const alFallar = espia<[unknown, string]>();
  const deshacer = espia();
  let hook!: UseOptimisticMutationResult<string>;
  const pintado = pintor.montar(() => {
    hook = useOptimisticMutation(accion, { onMutate: () => deshacer, onError: alFallar, ...opts });
    return null;
  }, {});
  pintado.arbol();
  await hook.mutate("x");
  pintado.arbol();
  return { error: hook.error, deshizo: deshacer.llamadas.length, avisos: alFallar.llamadas.map(([e]) => (e as Error).message), causas: alFallar.llamadas.map(([e]) => (e as Error).cause) };
}

const lanza = (mensaje: string) => async () => { throw new TypeError(mensaje); };

test("sin red o con el servidor caido se dice en español, y no que fallo: no se sabe", async () => {
  for (const ingles of ["Failed to fetch", "Load failed", "An unexpected response was received from the server."]) {
    const { error, avisos, causas, deshizo } = await mutar(lanza(ingles));
    assert.equal(error, MENSAJE_SIN_RESPUESTA, ingles);
    assert.deepEqual(avisos, [MENSAJE_SIN_RESPUESTA]);
    assert.equal((causas[0] as Error).message, ingles, "el original va en cause");
    assert.equal(deshizo, 1);
  }
});

test("quien llama puede poner su propio aviso", async () => {
  const { error, avisos } = await mutar(lanza("Failed to fetch"), { sinRespuesta: "No se pudo enviar el mensaje" });
  assert.deepEqual([error, avisos], ["No se pudo enviar el mensaje", ["No se pudo enviar el mensaje"]]);
});

test("un texto nuestro se respeta, lo lance o lo devuelva la accion", async () => {
  const nuestro = "Ya no puedes cancelar esta cita.";
  assert.equal((await mutar(lanza(nuestro))).error, nuestro);
  assert.equal((await mutar(async () => ({ error: nuestro }))).error, nuestro);
});

test("si sale bien no hay aviso ni se deshace nada", async () => {
  const { error, avisos, deshizo } = await mutar(async () => ({ success: true }));
  assert.deepEqual([error, avisos, deshizo], [null, [], 0]);
});
