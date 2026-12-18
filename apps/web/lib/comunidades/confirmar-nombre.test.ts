import assert from "node:assert/strict";
import test from "node:test";
import { nombreConfirmado, normalizarNombreConfirmacion } from "./confirmar-nombre";

test("el nombre exacto confirma", () => {
  assert.equal(nombreConfirmado("Mercado San José", "Mercado San José"), true);
});

test("mayusculas, tildes y espacios de mas no impiden confirmar", () => {
  assert.equal(nombreConfirmado("mercado san jose", "Mercado San José"), true);
  assert.equal(nombreConfirmado("  MERCADO   SAN JOSÉ  ", "Mercado San José"), true);
  assert.equal(nombreConfirmado("Mercado San Jose", "Mercado San José"), true);
  assert.equal(nombreConfirmado("Ñandú", "ñandu"), true);
});

test("un nombre incompleto, otro nombre o vacio no confirman", () => {
  assert.equal(nombreConfirmado("Mercado San", "Mercado San José"), false);
  assert.equal(nombreConfirmado("Mercado San José 2", "Mercado San José"), false);
  assert.equal(nombreConfirmado("", "Mercado San José"), false);
  assert.equal(nombreConfirmado("   ", "Mercado San José"), false);
});

test("una comunidad sin nombre nunca se confirma", () => {
  assert.equal(nombreConfirmado("", ""), false);
  assert.equal(nombreConfirmado("   ", "  "), false);
});

test("normalizar colapsa espacios internos y quita los de los bordes", () => {
  assert.equal(normalizarNombreConfirmacion("\tLos  Héroes\n"), "los heroes");
});
