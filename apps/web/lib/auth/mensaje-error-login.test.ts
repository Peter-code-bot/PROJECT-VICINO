import test from "node:test";
import assert from "node:assert/strict";
import { mensajeErrorDeLogin } from "./mensaje-error-login";

test("devuelve cadena vacia sin parametro error", () => {
  assert.equal(mensajeErrorDeLogin(null), "");
  assert.equal(mensajeErrorDeLogin(undefined), "");
  assert.equal(mensajeErrorDeLogin("   "), "");
});

test("traduce los codigos conocidos de auth y rate limit a mensajes en espanol", () => {
  assert.match(mensajeErrorDeLogin("too_many_requests"), /Demasiados intentos/i);
  assert.match(mensajeErrorDeLogin("access_denied"), /Cancelaste/i);
  assert.match(mensajeErrorDeLogin("auth_callback_failed"), /No pudimos completar/i);
});

test("un motivo con el nombre de algo que todo objeto trae da el mensaje general", () => {
  for (const codigo of ["__proto__", "constructor", "toString", "hasOwnProperty"]) {
    assert.equal(mensajeErrorDeLogin(codigo), mensajeErrorDeLogin("auth_callback_failed"), codigo);
  }
});

test("nunca refleja texto arbitrario de la URL ante codigos desconocidos", () => {
  const mensaje = mensajeErrorDeLogin("<script>alert('xss')</script>Texto arbitrario");
  assert.equal(mensaje, mensajeErrorDeLogin("auth_callback_failed"));
  assert.equal(mensaje.includes("<script>"), false);
  assert.equal(mensaje.includes("arbitrario"), false);
});
