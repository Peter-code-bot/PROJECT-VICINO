/**
 * La memoria de sesión con una lista que crece por páginas (SessionCache.extend).
 * Lo demás de la memoria se prueba en scripts/test-vicino-phases.ts.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { SessionCache } from "./session-cache";

const CLAVE = "/api/session/chats?leidos=30";
const HASTA_60 = "/api/session/chats?leidos=60";
const lista = (...value: string[]) => Response.json({ userId: "a", value });

/** `pedidas` son las rutas que se leyeron, en orden; `contesta` dice qué trae cada una. */
function memoria(contesta: (ruta: string) => Response | Promise<Response>) {
  const pedidas: string[] = [];
  const senales: AbortSignal[] = [];
  const cache = new SessionCache("a", async (ruta, opciones) => {
    pedidas.push(String(ruta));
    senales.push(opciones!.signal!);
    return contesta(String(ruta));
  });
  cache.seed(CLAVE, ["uno"], "render-1");
  const guardado = () => cache.snapshot<string[]>(CLAVE).data;
  return { cache, pedidas, senales, guardado, ampliar: (antes = guardado()!) => cache.extend(CLAVE, antes, ["uno", "dos"], HASTA_60) };
}

test("la página que llega se queda, y desde ahí se relee hasta donde ya se ve", async () => {
  const { cache, pedidas, guardado, ampliar } = memoria(() => lista("nuevo", "uno", "dos"));
  const { updatedAt } = cache.snapshot(CLAVE);
  const soltar = cache.subscribe(CLAVE, () => {});

  assert.equal(ampliar(), true);
  assert.deepEqual(cache.snapshot(CLAVE), { data: ["uno", "dos"], updatedAt, pending: false }, "lo de antes no se da por recién leído");
  assert.deepEqual(pedidas, []);

  cache.invalidate("/api/session/chats");
  await cache.load(CLAVE);
  assert.deepEqual([pedidas, guardado()], [[HASTA_60], ["nuevo", "uno", "dos"]]);

  cache.mutate<string[]>(CLAVE, (filas) => filas.filter((id) => id !== "dos"));
  await cache.load(CLAVE);
  assert.deepEqual(pedidas, [HASTA_60, HASTA_60]);
  soltar();
});

test("una página que es de una lista anterior no se junta: se relee todo y mientras se queda lo que había", async () => {
  const { cache, pedidas, guardado, ampliar } = memoria(() => lista("nuevo", "uno", "dos"));
  const antes = guardado()!;
  cache.seed(CLAVE, ["nuevo"], "render-2");

  assert.equal(ampliar(antes), false);
  assert.deepEqual(guardado(), ["nuevo"]);
  await cache.load(CLAVE);
  assert.deepEqual([pedidas, guardado()], [[HASTA_60], ["nuevo", "uno", "dos"]]);
});

test("una lectura corta que venía en camino no encoge la lista que acaba de crecer", async () => {
  let llega!: (respuesta: Response) => void;
  const corta = new Promise<Response>((listo) => { llega = listo; });
  const { cache, pedidas, senales, guardado, ampliar } = memoria((ruta) => (ruta === HASTA_60 ? lista("uno", "dos") : corta));
  const lectura = cache.load(CLAVE, true);

  assert.equal(ampliar(), true);
  assert.ok(senales[0]!.aborted);
  llega(lista("uno"));
  await lectura;
  await cache.load(CLAVE);
  assert.deepEqual([pedidas, guardado()], [[CLAVE, HASTA_60], ["uno", "dos"]]);
});

test("un render nuevo del servidor trae solo el principio: no encoge la lista, y se relee", async () => {
  const { cache, pedidas, guardado, ampliar } = memoria(() => lista("nuevo", "uno", "dos"));
  ampliar();

  assert.equal(cache.seed(CLAVE, ["nuevo"], "render-2"), false);
  assert.deepEqual(guardado(), ["uno", "dos"]);
  await cache.load(CLAVE);
  assert.deepEqual([pedidas, guardado()], [[HASTA_60], ["nuevo", "uno", "dos"]]);

  cache.seed(CLAVE, ["nuevo"], "render-2");
  await cache.load(CLAVE);
  assert.equal(pedidas.length, 1, "el mismo render otra vez no pide nada");
});

test("con la lista en pantalla, el render nuevo la relee sin esperar", async () => {
  const { cache, pedidas, ampliar } = memoria(() => lista("nuevo", "uno", "dos"));
  ampliar();
  const soltar = cache.subscribe(CLAVE, () => {});

  cache.seed(CLAVE, ["nuevo"], "render-2");
  assert.deepEqual(pedidas, [HASTA_60]);
  await cache.load(CLAVE);
  soltar();
});

test("al olvidar la clave se empieza otra vez desde el principio, y con la sesión cerrada no se guarda nada", async () => {
  const { cache, pedidas, guardado, ampliar } = memoria(() => lista("uno"));
  ampliar();
  const soltar = cache.subscribe(CLAVE, () => {});
  cache.drop("/api/session/chats");
  await cache.load(CLAVE);
  assert.deepEqual(pedidas, [CLAVE]);
  soltar();

  const antes = guardado()!;
  cache.clear();
  assert.equal(ampliar(antes), false);
  assert.equal(guardado(), undefined);
});
