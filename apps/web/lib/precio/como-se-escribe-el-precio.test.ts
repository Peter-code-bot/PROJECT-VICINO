/** Sin centavos cuando el precio es entero; con dos decimales cuando no. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { formatPrice } from "@vicino/shared";

test("entero, sin centavos", () => {
  for (const [precio, dicho] of [[150, "$150"], [1250000, "$1,250,000"], [0, "$0"], ["150.00", "$150"], [22.999, "$23"]] as const) {
    assert.equal(formatPrice(precio), dicho);
  }
});

test("con centavos, siempre dos decimales", () => {
  for (const [precio, dicho] of [[22.5, "$22.50"], ["22.5", "$22.50"], [1999.9, "$1,999.90"], [0.05, "$0.05"], [10.256, "$10.26"]] as const) {
    assert.equal(formatPrice(precio), dicho);
  }
});

test("sin número no hay precio", () => {
  for (const precio of [null, undefined, "", "no es un número", NaN, Infinity]) assert.equal(formatPrice(precio), null);
});
