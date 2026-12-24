/** Dónde se baja la app: a cada teléfono, su tienda. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { tiendasPara } from "./tiendas";

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const ANDROID = "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const COMPUTADORA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const IPAD = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15";

const textos = (userAgent: string) => tiendasPara(userAgent).map(({ texto }) => texto);

test("un iPhone ve solo la App Store y un Android solo Google Play", () => {
  assert.deepEqual(textos(IPHONE), ["Bajar en la App Store"]);
  assert.deepEqual(textos(ANDROID), ["Bajar en Google Play"]);
});

test("en una computadora salen las dos; un iPad se presenta como Mac y también", () => {
  for (const cual of [COMPUTADORA, IPAD, ""]) assert.deepEqual(textos(cual), ["Bajar en la App Store", "Bajar en Google Play"]);
});

test("cada enlace va a la ficha de VICINO, sin marcas de seguimiento", () => {
  const direcciones = tiendasPara("").map(({ href }) => href);
  assert.deepEqual(direcciones, [
    "https://apps.apple.com/mx/app/vicino/id6779282941",
    "https://play.google.com/store/apps/details?id=com.vicino.mx",
  ]);
});
