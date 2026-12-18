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
