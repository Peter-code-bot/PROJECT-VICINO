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

/** Lo que lanza redirect() en Next 16.4.6 (next/dist/client/components/redirect-error.js). */
function avisoDeRedireccion(): Error {
  return Object.assign(new Error("NEXT_REDIRECT"), {
    digest: "NEXT_REDIRECT;replace;/comida/tacos-sinteticos?from=publication;303;",
  });
}

/**
 * Al publicar o editar, la Server Action termina con redirect(): Next navega a
 * la ficha y ademas rechaza la promesa de la accion con este aviso, que React
 * reporta como error global. En la web lo tira @sentry/nextjs
 * (NextRedirectErrorFilter); en la app llegaba como CAPACITOR-2 y CAPACITOR-7.
 */
test("antesDeEnviarError tira el aviso NEXT_REDIRECT de redirect(), con el criterio de @sentry/nextjs", () => {
  // Con la excepcion original (onerror y captureException la pasan): por el digest.
  assert.equal(antesDeEnviarError({}, { originalException: avisoDeRedireccion() }), null);
  // Sin excepcion original: por el texto exacto, el mismo respaldo que usa la web.
  assert.equal(antesDeEnviarError({ exception: { values: [{ type: "Error", value: "NEXT_REDIRECT" }] } }), null);
});

test("antesDeEnviarError sigue mandando lo que solo se parece al aviso de redirect()", () => {
  const mencion = new Error("fallo despues de NEXT_REDIRECT");
  const conMencion = { exception: { values: [{ type: "Error", value: mencion.message }] } };
  assert.notEqual(antesDeEnviarError(conMencion, { originalException: mencion }), null);
  const otroDigest = Object.assign(new Error("Dynamic server usage"), { digest: "DYNAMIC_SERVER_USAGE" });
  assert.notEqual(antesDeEnviarError({}, { originalException: otroDigest }), null);
  // Un evento con forma rara no revienta el filtro: se manda.
  assert.notEqual(antesDeEnviarError({ exception: { values: "no es lista" } }), null);
});

test("antesDeEnviarError tira el ruido y sanea lo demas, nunca null por el saneo", () => {
  assert.equal(antesDeEnviarError({}, { originalException: new Error("ResizeObserver loop limit exceeded") }), null);
  const limpio = antesDeEnviarError(
    { request: { url: "https://vicinomarket.com/admin/users?q=correo%40ejemplo.com" } },
    { originalException: Object.create(null) },
  );
  assert.deepEqual(limpio, { request: { url: "https://vicinomarket.com/admin/users" } });
});
