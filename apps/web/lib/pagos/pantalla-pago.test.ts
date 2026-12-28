import assert from "node:assert/strict";
import test from "node:test";
import type { Stripe } from "@stripe/stripe-js";
import { loadStripe } from "@stripe/stripe-js/pure";
import { TOPE_ACCION_MS } from "../auth/con-tope";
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

/** Un documento donde cada script de Stripe se queda descargando hasta que la prueba diga. */
function documentoLento(t: { after: (fn: () => void) => void }) {
  class Script extends EventTarget {
    src = "";
    parentNode = { removeChild: (s: Script) => void puestos.splice(puestos.indexOf(s), 1) };
  }
  const puestos: Script[] = [];
  const pedidos: Script[] = [];
  const documento = {
    querySelectorAll: () => [...puestos],
    createElement: () => new Script(),
    head: { appendChild: (s: Script) => { puestos.push(s); pedidos.push(s); } },
  };
  const ventana: { Stripe?: unknown } = {};
  const global = globalThis as unknown as Record<string, unknown>;
  Object.assign(global, { window: ventana, document: documento });
  t.after(() => { delete global.window; delete global.document; });
  return { ventana, pedidos };
}

test("cargarStripeDeCuenta: si Stripe.js no termina de cargar, a los 20 segundos lo dice y lo vuelve a pedir", async (t) => {
  olvidarCargasDeStripe();
  const { ventana, pedidos } = documentoLento(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const vuelta = () => new Promise((listo) => setImmediate(listo));
  // Con el cargador real: por si solo espera sin fin, y otra llamada se cuelga de la misma descarga.
  for (const vez of [1, 2, 3]) {
    let queda = "esperando";
    cargarStripeDeCuenta("pk_test_1", "acct_1", loadStripe).then(() => { queda = "lista"; }, (e: Error) => { queda = e.message; });
    await vuelta();
    t.mock.timers.tick(TOPE_ACCION_MS - 1);
    await vuelta();
    assert.equal(queda, "esperando", `intento ${vez}`);
    t.mock.timers.tick(1);
    await vuelta();
    assert.equal(queda, "tope", `intento ${vez}`);
  }
  assert.ok(pedidos.length >= 3, `se pidió ${pedidos.length} veces`);

  // La conexion vuelve: el siguiente intento abre.
  const ultima = cargarStripeDeCuenta("pk_test_1", "acct_1", loadStripe);
  await vuelta();
  ventana.Stripe = Object.assign(() => STRIPE_FALSO, { version: "endive" });
  pedidos.at(-1)!.dispatchEvent(new Event("load"));
  assert.equal(await ultima, STRIPE_FALSO);
  t.mock.timers.tick(TOPE_ACCION_MS * 2);
  assert.equal(await cargarStripeDeCuenta("pk_test_1", "acct_1", loadStripe), STRIPE_FALSO, "la que ya cargo no vence");
});

test("urlDeRegreso: mismo origen y ruta de la orden codificada", () => {
  assert.equal(
    urlDeRegreso("https://vicinomarket.com", "00000000-0000-4000-8000-000000000001"),
    "https://vicinomarket.com/pagar/00000000-0000-4000-8000-000000000001",
  );
  assert.equal(urlDeRegreso("https://vicinomarket.com", "a/b?c"), "https://vicinomarket.com/pagar/a%2Fb%3Fc");
  // Un id con esquema o doble barra no saca la URL del origen.
  assert.equal(new URL(urlDeRegreso("https://vicinomarket.com", "//otro.com")).origin, "https://vicinomarket.com");
});

test("siguientePaso: solo autorizada es apartado; cada estado tiene paso", () => {
  assert.deepEqual(siguientePaso("pendiente_pago"), { tipo: "pagar" });
  assert.deepEqual(siguientePaso("autorizada"), { tipo: "apartado" });
  for (const estado of ["captura_pendiente", "captura_fallida", "cobrada", "en_disputa", "cancelada", "expirada", "reembolsada"] as const) {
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
