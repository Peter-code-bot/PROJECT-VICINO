/** Proponer una venta, buscar productos y elegir uno van por su ruta: si no contestan a tiempo se cortan, y eso no es un «no». */
import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { cargarReal } from "../pruebas/cargar-real";

type Venta = typeof import("./proponer-venta");
type Producto = typeof import("./producto-del-chat");
interface Pedido { ruta: string; metodo: string; cuerpo: unknown }

const PROPUESTA = { productId: "p1", chatId: "c1", expectedRevision: 4, idempotencyKey: "k1", precioAcordado: 180, cantidad: 1 };
const BUSQUEDA = { chatId: "c1", sellerId: "u2", query: "taza" };
const ELECCION = { chatId: "c1", productId: "p1", expectedRevision: 4 };

afterEach(() => mock.timers.reset());

/** Los tres, con una red que hace lo que diga `contesta`. */
async function clientes(contesta: () => Promise<Response>) {
  const pedidos: Pedido[] = [];
  const fetch = (ruta: string, { method, body, signal }: { method: string; body: string; signal: AbortSignal }) => new Promise<Response>((listo, falla) => {
    pedidos.push({ ruta, metodo: method, cuerpo: JSON.parse(body) });
    signal.addEventListener("abort", () => falla(signal.reason));
    contesta().then(listo, falla);
  });
  const { proponerVenta } = await cargarReal<Venta>("lib/chat/proponer-venta.ts", { globales: { fetch } });
  const { leerCatalogo, elegirProducto } = await cargarReal<Producto>("lib/chat/producto-del-chat.ts", { globales: { fetch } });
  return { pedidos, proponerVenta, leerCatalogo, elegirProducto };
}
type Clientes = Awaited<ReturnType<typeof clientes>>;

const CASOS: Array<[string, (c: Clientes) => Promise<unknown>, Pedido, number]> = [
  ["proponer", (c) => c.proponerVenta(PROPUESTA), { ruta: "/api/chat/operaciones", metodo: "PUT", cuerpo: PROPUESTA }, 20],
  ["buscar", (c) => c.leerCatalogo(BUSQUEDA, new AbortController()), { ruta: "/api/chat/producto", metodo: "POST", cuerpo: BUSQUEDA }, 15],
  ["elegir", (c) => c.elegirProducto(ELECCION), { ruta: "/api/chat/producto", metodo: "PATCH", cuerpo: ELECCION }, 20],
];

test("cada uno pide a su ruta lo que se le dio y devuelve lo que ella conteste, también un rechazo", async () => {
  for (const [caso, pedir, esperado] of CASOS) {
    const rechazo = { error: "El producto del chat cambió.", code: "PRODUCT_CHANGED" };
    const red = await clientes(async () => Response.json(rechazo));
    assert.deepEqual(await pedir(red), rechazo, caso);
    assert.deepEqual(red.pedidos, [esperado], caso);
  }
});

test("si no contesta se corta: lo que cambia algo a los 20 segundos, y lo que se lee a los 15", async () => {
  for (const [caso, pedir, , segundos] of CASOS) {
    const red = await clientes(() => new Promise(() => {}));
    mock.timers.enable({ apis: ["setTimeout"] });
    let quedo = "esperando";
    const intento = pedir(red).then(() => { quedo = "contestó"; }, (error: unknown) => { quedo = (error as Error).name; });
    mock.timers.tick(segundos * 1_000 - 1);
    await Promise.resolve();
    assert.equal(quedo, "esperando", caso);
    mock.timers.tick(1);
    await intento;
    assert.equal(quedo, "AbortError", caso);
    mock.timers.reset();
  }
});

test("sin red, o si la ruta falla, lanza: quien llama no lo confunde con una respuesta", async () => {
  for (const [caso, pedir] of CASOS) {
    await assert.rejects(pedir(await clientes(async () => { throw new TypeError("Failed to fetch"); })), TypeError, caso);
    await assert.rejects(pedir(await clientes(async () => Response.json({ error: "origen" }, { status: 403 }))), /403/, caso);
  }
});

test("una búsqueda de productos que ya no hace falta se corta desde fuera", async () => {
  // Con el reloj detenido, el tope no la corta.
  mock.timers.enable({ apis: ["setTimeout"] });
  const red = await clientes(() => new Promise(() => {}));
  const corte = new AbortController();
  let quedo = "esperando";
  void red.leerCatalogo(BUSQUEDA, corte).catch((error: unknown) => { quedo = (error as Error).name; });
  corte.abort();
  await new Promise((listo) => setImmediate(listo));
  assert.equal(quedo, "AbortError");
});
