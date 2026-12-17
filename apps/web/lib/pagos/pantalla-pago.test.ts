import assert from "node:assert/strict";
import test from "node:test";
import type { Stripe } from "@stripe/stripe-js";
import {
  cargarStripeDeCuenta,
  olvidarCargasDeStripe,
  rutaDeRegresoAlChat,
  siguientePaso,
  urlDeRegreso,
} from "./pantalla-pago";
import { ESTADOS_ORDEN } from "./tipos";

const STRIPE_FALSO = { falso: true } as unknown as Stripe;

test("cargarStripeDeCuenta: una sola carga por llave y cuenta, con la cuenta en stripeAccount", async () => {
  olvidarCargasDeStripe();
  const llamadas: Array<[string, { stripeAccount: string }]> = [];
  const cargar = async (llave: string, opciones: { stripeAccount: string }) => {
    llamadas.push([llave, opciones]);
    return STRIPE_FALSO;
  };
  const a = cargarStripeDeCuenta("pk_test_1", "acct_1", cargar);
  const b = cargarStripeDeCuenta("pk_test_1", "acct_1", cargar);
  assert.equal(a, b, "la misma promesa entre renders");
  assert.equal(await a, STRIPE_FALSO);
  await cargarStripeDeCuenta("pk_test_1", "acct_2", cargar);
  assert.deepEqual(llamadas, [
    ["pk_test_1", { stripeAccount: "acct_1" }],
    ["pk_test_1", { stripeAccount: "acct_2" }],
  ]);
});

test("cargarStripeDeCuenta: una carga fallida no se queda en memoria", async () => {
  olvidarCargasDeStripe();
  let intentos = 0;
  const cargar = async () => {
    intentos += 1;
    if (intentos === 1) throw new Error("red");
    return STRIPE_FALSO;
  };
  await assert.rejects(cargarStripeDeCuenta("pk_test_1", "acct_1", cargar));
  assert.equal(await cargarStripeDeCuenta("pk_test_1", "acct_1", cargar), STRIPE_FALSO);
  assert.equal(intentos, 2);
});

test("urlDeRegreso: mismo origen, ruta de la orden codificada y volver=1", () => {
  assert.equal(
    urlDeRegreso("https://vicinomarket.com", "00000000-0000-4000-8000-000000000001"),
    "https://vicinomarket.com/pagar/00000000-0000-4000-8000-000000000001?volver=1",
  );
  assert.equal(urlDeRegreso("https://vicinomarket.com", "a/b?c"), "https://vicinomarket.com/pagar/a%2Fb%3Fc?volver=1");
  // Un id con esquema o doble barra no saca la URL del origen.
  assert.equal(new URL(urlDeRegreso("https://vicinomarket.com", "//otro.com")).origin, "https://vicinomarket.com");
});

test("siguientePaso: solo autorizada o posterior es apartado; cada estado tiene paso", () => {
  assert.deepEqual(siguientePaso("pendiente_pago"), { tipo: "pagar" });
  for (const estado of ["autorizada", "captura_pendiente", "captura_fallida", "cobrada", "en_disputa"] as const) {
    assert.deepEqual(siguientePaso(estado), { tipo: "apartado" }, estado);
  }
  for (const estado of ["cancelada", "expirada", "reembolsada"] as const) {
    const paso = siguientePaso(estado);
    assert.equal(paso.tipo, "cerrada", estado);
  }
  for (const estado of ESTADOS_ORDEN) assert.ok(siguientePaso(estado), estado);
});

test("rutaDeRegresoAlChat: chat codificado, o la lista sin chat", () => {
  assert.equal(rutaDeRegresoAlChat("abc"), "/chat/abc");
  assert.equal(rutaDeRegresoAlChat("a/b"), "/chat/a%2Fb");
  assert.equal(rutaDeRegresoAlChat(null), "/chat");
});
