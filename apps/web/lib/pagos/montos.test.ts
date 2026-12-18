import assert from "node:assert/strict";
import test from "node:test";
import { formatearCentavos, pesosACentavos } from "./montos";

test("montos: formato y conversion exacta", () => {
  assert.equal(formatearCentavos(15000), "$150.00");
  assert.equal(formatearCentavos(15050), "$150.50");
  assert.equal(formatearCentavos(7), "$0.07");
  assert.equal(formatearCentavos(0), "$0.00");
  assert.equal(formatearCentavos(150000), "$1,500.00");
  assert.equal(formatearCentavos(123456789), "$1,234,567.89");
  assert.equal(formatearCentavos(-1000), "-$10.00");
  assert.equal(formatearCentavos(1.5), "$—");
  assert.equal(formatearCentavos(Number.NaN), "$—");

  assert.equal(pesosACentavos("150.5"), 15050);
  assert.equal(pesosACentavos("150"), 15000);
  assert.equal(pesosACentavos(" 150.55 "), 15055);
  assert.equal(pesosACentavos("0.07"), 7);
  // 150.55 * 100 en coma flotante es 15054.999...: aqui no pasa por ahi.
  assert.equal(pesosACentavos("1150.55"), 115055);
  assert.equal(pesosACentavos("0"), 0);
  for (const malo of ["1.234", "1,500", "", " ", "-5", "+5", "1e3", "abc", "150.", ".5", "1.5.0", "1234567890", "١٢٣"]) {
    assert.equal(pesosACentavos(malo), null, JSON.stringify(malo));
  }
});
