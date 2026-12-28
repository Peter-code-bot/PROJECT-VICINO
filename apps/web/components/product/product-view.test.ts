/** La ficha avisa que alguien la abrió: una vez, por la ruta del servidor, y sin que se note si falla. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal } from "../../lib/pruebas/cargar-real";

const PAN = "00000000-0000-4000-8000-000000000001";
const FLORES = "00000000-0000-4000-8000-000000000002";

async function abrir(busqueda = "", contesta: () => Promise<Response> = async () => new Response(null, { status: 204 })) {
  const pedidas: Array<{ url: string; opciones: RequestInit }> = [];
  const efectos: Array<() => unknown> = [];
  const escuchas = new Set<() => void>();
  const document = {
    visibilityState: "visible",
    addEventListener: (_evento: string, escucha: () => void) => escuchas.add(escucha),
    removeEventListener: (_evento: string, escucha: () => void) => escuchas.delete(escucha),
  };
  const contada = { current: null };
  const { ProductView } = await cargarReal<typeof import("./product-view")>("components/product/product-view.tsx", {
    stubs: {
      react: { useEffect: (efecto: () => unknown) => efectos.push(efecto), useRef: () => contada },
      "@/lib/metricas/flags": { behaviorCaptureEnabled: () => false },
      "@/lib/metricas/capture": { recordListingOpen: () => {} },
    },
    globales: {
      document,
      window: { location: new URL(`https://vicino.test/comida/pan${busqueda}`) },
      fetch: (url: string, opciones: RequestInit) => { pedidas.push({ url, opciones }); return contesta(); },
    },
  });
  return {
    pedidas,
    pintar: (productId = PAN) => { ProductView({ productId }); efectos.splice(0).forEach((efecto) => efecto()); },
    seVe: (visible: boolean) => { document.visibilityState = visible ? "visible" : "hidden"; escuchas.forEach((escucha) => escucha()); },
    cuerpos: () => pedidas.map(({ opciones }) => JSON.parse(String(opciones.body)) as unknown),
  };
}

test("avisa una vez por publicación, ya pintada y a la vista", async () => {
  const ficha = await abrir();
  ficha.seVe(false);
  ficha.pintar();
  assert.deepEqual(ficha.pedidas, []);
  ficha.seVe(true);
  ficha.seVe(false);
  ficha.seVe(true);
  assert.deepEqual(ficha.cuerpos(), [{ publicacion: PAN }]);
  ficha.pintar(FLORES);
  assert.deepEqual(ficha.cuerpos(), [{ publicacion: PAN }, { publicacion: FLORES }]);
  for (const { url, opciones: { method, keepalive } } of ficha.pedidas) {
    assert.deepEqual([url, method, keepalive], ["/api/publicaciones/visita", "POST", true]);
  }
});

test("dice por qué canal llegó, y de uno que no conoce no manda el texto", async () => {
  for (const [busqueda, canal] of [["?utm_source=instagram", "instagram"], ["?from=x&utm_source=impreso", "impreso"],
    ["?utm_source=volante-de-juan", "otro"]] as const) {
    const ficha = await abrir(busqueda);
    ficha.pintar();
    assert.deepEqual(ficha.cuerpos(), [{ publicacion: PAN, canal }]);
  }
});

test("si no se puede contar, no se dice nada", async (t) => {
  const dicho = (["warn", "error"] as const).map((metodo) => t.mock.method(console, metodo, () => {}));
  for (const contesta of [async () => { throw new TypeError("Failed to fetch"); }, async () => new Response(null, { status: 500 })]) {
    (await abrir("", contesta)).pintar();
    await new Promise((listo) => setImmediate(listo));
  }
  assert.deepEqual(dicho.map(({ mock }) => mock.callCount()), [0, 0]);
});
