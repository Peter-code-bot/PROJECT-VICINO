/** Lo que se manda a buscar se mide como lo mide la base: si no, la caja pediria algo que la base rechaza. */
import assert from "node:assert/strict";
import test from "node:test";
import { MAX_LETRAS_BUSCAR, MIN_LETRAS_BUSCAR, textoABuscar } from "./buscar";

test("quita los espacios de más, y no toca acentos, mayúsculas ni signos", () => {
  assert.equal(textoABuscar("  Los   Vecinos\tde  Ángelópolis "), "Los Vecinos de Ángelópolis");
  assert.equal(textoABuscar("100%_\\"), "100%_\\");
});

test("con menos letras de las que pide la base no hay nada que buscar, y con más se manda lo que cabe", () => {
  for (const escrito of ["", "  ", "ve", "   ve   "]) assert.equal(textoABuscar(escrito), null, JSON.stringify(escrito));
  assert.equal(textoABuscar("a".repeat(MIN_LETRAS_BUSCAR)), "aaa");
  assert.equal(textoABuscar("a".repeat(MAX_LETRAS_BUSCAR))?.length, MAX_LETRAS_BUSCAR);
  for (const escrito of ["a".repeat(MAX_LETRAS_BUSCAR + 1), "½".repeat(MAX_LETRAS_BUSCAR / 2)]) {
    assert.equal(textoABuscar(escrito)?.length, MAX_LETRAS_BUSCAR, escrito);
  }
});

test("un emoji, una letra con su tilde aparte y un número hecho con teclas cuentan como una", () => {
  assert.equal(textoABuscar("🌳🌳"), null);
  assert.equal(textoABuscar("🌳🌳🌳"), "🌳🌳🌳");
  assert.equal(textoABuscar("e\u0301e\u0301"), null);
  assert.equal(textoABuscar("1️⃣2️⃣"), null);
  assert.equal(textoABuscar("❤️❤️"), null);
  // Al normalizar deja un espacio, que tampoco es una letra.
  assert.equal(textoABuscar("ve\u00b4"), null);
  assert.equal(textoABuscar("1️⃣2️⃣3️⃣"), "1️⃣2️⃣3️⃣");
});
