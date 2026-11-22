import assert from "node:assert/strict";
import test from "node:test";
import { antesDeEnviarError, esRuidoConocido } from "./ruido-conocido";

test("esRuidoConocido reconoce el ruido del navegador y no revienta con una excepcion rara", () => {
  assert.ok(esRuidoConocido({ originalException: new Error("ResizeObserver loop completed with undelivered notifications.") }));
  assert.ok(esRuidoConocido({ originalException: "Non-Error promise rejection captured with value: x" }));
  assert.ok(!esRuidoConocido({ originalException: new Error("sintetico") }));
  assert.ok(!esRuidoConocido(undefined));
  // String() de un objeto sin prototipo lanza TypeError: no debe tirar el evento por eso.
  assert.ok(!esRuidoConocido({ originalException: Object.create(null) }));
});

test("antesDeEnviarError tira el ruido y sanea lo demas, nunca null por el saneo", () => {
  assert.equal(antesDeEnviarError({}, { originalException: new Error("ResizeObserver loop limit exceeded") }), null);
  const limpio = antesDeEnviarError(
    { request: { url: "https://vicinomarket.com/admin/users?q=correo%40ejemplo.com" } },
    { originalException: Object.create(null) },
  );
  assert.deepEqual(limpio, { request: { url: "https://vicinomarket.com/admin/users" } });
});
