import { test } from "node:test";
import assert from "node:assert/strict";
import { rutaSinReplay } from "./rutas-sin-replay";

test("rutaSinReplay: /pagar y sus subrutas no graban; lo parecido si", () => {
  assert.equal(rutaSinReplay("/pagar"), true);
  assert.equal(rutaSinReplay("/pagar/abc"), true);
  assert.equal(rutaSinReplay("/pagar/abc/def"), true);
  assert.equal(rutaSinReplay("/pagarx"), false);
  assert.equal(rutaSinReplay("/chat/1"), false);
  assert.equal(rutaSinReplay("/"), false);
  assert.equal(rutaSinReplay("/vender/pagos"), false);
});

test("rutaSinReplay: tampoco la pagina de una solicitud de borrado, que lleva su codigo en el enlace de correo", () => {
  assert.equal(rutaSinReplay(`/borrado-de-datos/${"0a".repeat(16)}`), true);
  assert.equal(rutaSinReplay("/borrado-de-datosx/1"), false);
  assert.equal(rutaSinReplay("/eliminar-cuenta"), false);
});

test("rutaSinReplay: tampoco donde se inicia sesion si de ahi se pasa a pagar", () => {
  const PAGAR = encodeURIComponent("/pagar/abc");
  for (const pantalla of ["/login", "/register", "/confirmar-cuenta"]) {
    assert.equal(rutaSinReplay(pantalla, `?next=${PAGAR}`), true, pantalla);
  }
  assert.equal(rutaSinReplay("/login", "?next=/pagar/abc"), true, "sin codificar");
  assert.equal(rutaSinReplay("/login", `?error=enlace&next=${PAGAR}`), true, "con otro parametro antes");
  assert.equal(rutaSinReplay("/login", `?next=${encodeURIComponent("/pagar?volver=chat")}`), true, "el destino lleva parametros");
  assert.equal(rutaSinReplay("/login", `?next=${encodeURIComponent(`/confirmar-cuenta?next=${PAGAR}`)}`), true, "el destino lleva otro adentro");
});

test("rutaSinReplay: iniciar sesion para ir a cualquier otra parte si se graba", () => {
  for (const search of ["", "?next=", "?next=%2F", "?next=%2Fchat%2F1", "?next=%2Fpagarx", "?volver=%2Fpagar%2Fabc", `?next=${encodeURIComponent("/buscar?q=/pagar/abc")}`, "?next=%E0%A4%A"]) {
    assert.equal(rutaSinReplay("/login", search), false, search);
  }
});
