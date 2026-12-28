import assert from "node:assert/strict";
import { test } from "node:test";
import { formatPrice } from "@vicino/shared";
import { tamanoDelTotal } from "./tamano-del-total";

test("el total del mes se achica solo cuando ya no cabe", () => {
  assert.equal(tamanoDelTotal(formatPrice(0)), "text-3xl");
  assert.equal(tamanoDelTotal(formatPrice(128_400)), "text-3xl");
  assert.match(tamanoDelTotal(formatPrice(1_978_700)), /^text-2xl /);
  assert.match(tamanoDelTotal(formatPrice(197_870_000)), /^text-xl /);
});
