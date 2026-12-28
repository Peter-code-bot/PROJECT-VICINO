import assert from "node:assert/strict";
import { test } from "node:test";
import { CoverageError, requestCoverage } from "./coverage-client";

/** Lo cuidaba test-s10-map-browser.ts, que probaba la pantalla del mapa anterior. */
test("si el mapa no contesta en 15 segundos se avisa, y la peticion se corta", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let cortada = false;
  t.mock.method(globalThis, "fetch", (_url: string, { signal }: { signal: AbortSignal }) => new Promise((_listo, falla) => {
    signal.addEventListener("abort", () => { cortada = true; falla(new DOMException("Aborted", "AbortError")); });
  }));
  const pedido = requestCoverage({} as Parameters<typeof requestCoverage>[0], new AbortController().signal).then(() => null, (error: unknown) => error);
  t.mock.timers.tick(14_999);
  await Promise.resolve();
  assert.equal(cortada, false);
  t.mock.timers.tick(1);
  const error = await pedido;
  assert.ok(error instanceof CoverageError);
  assert.equal(error.message, "La conexión tardó demasiado. Intenta de nuevo.");
  assert.equal(cortada, true);
});
