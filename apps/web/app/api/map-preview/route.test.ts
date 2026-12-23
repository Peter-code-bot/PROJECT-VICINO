/** Si la persona se va antes de que llegue el mapa, tampoco se le sigue pidiendo a Apple. */
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { afterEach, test } from "node:test";
import { cargarReal } from "../../../lib/pruebas/cargar-real";

const CLAVES = ["APPLE_MAPKIT_TEAM_ID", "APPLE_MAPKIT_KEY_ID", "APPLE_MAPKIT_PRIVATE_KEY"] as const;
const antes = CLAVES.map((clave) => [clave, process.env[clave]] as const);
afterEach(() => {
  for (const [clave, valor] of antes) {
    if (valor === undefined) delete process.env[clave];
    else process.env[clave] = valor;
  }
});

async function pedirMapa(signal: AbortSignal, alPedir: (init: RequestInit, url: string) => Promise<Response>, center: { lat: number; lng: number } | null = { lat: 19.04, lng: -98.2 }) {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  process.env.APPLE_MAPKIT_TEAM_ID = "EQUIPO";
  process.env.APPLE_MAPKIT_KEY_ID = "LLAVE";
  process.env.APPLE_MAPKIT_PRIVATE_KEY = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const { POST } = await cargarReal<typeof import("./route")>("app/api/map-preview/route.ts", {
    stubs: {
      "server-only": {},
      "@/lib/rate-limit": { enforce: async () => ({ ok: true }), getClientIp: () => "203.0.113.1", readHeavyRateLimit: null },
    },
    globales: { fetch: (url: string, init: RequestInit) => alPedir(init, url) },
  });
  return POST(new Request("https://vicino.invalid/api/map-preview", {
    method: "POST", signal, body: JSON.stringify({ center, theme: "light" }),
  }));
}

test("al cancelarse la visita se corta la petición a Apple", async () => {
  const visita = new AbortController();
  let cortada = false;
  const respuesta = await pedirMapa(visita.signal, (init) => new Promise((_, fallar) => {
    init.signal?.addEventListener("abort", () => { cortada = true; fallar(new DOMException("cortada", "AbortError")); });
    visita.abort();
    // Sin la señal de la visita solo quedaría el tope de 10 s: aquí no se espera.
    setTimeout(() => fallar(new Error("nadie la cortó")), 50);
  }));
  assert.equal(cortada, true);
  assert.equal(respuesta.status, 503);
});

test("sin ubicación enseña Puebla y sus alrededores, sin llegar al mar", async () => {
  let pedida = "";
  await pedirMapa(new AbortController().signal, async (_init, url) => {
    pedida = url;
    return new Response(new Uint8Array([1]), { headers: { "Content-Type": "image/png" } });
  }, null);
  const consulta = new URL(pedida).searchParams;
  assert.equal(consulta.get("center"), "19.0414,-98.2063");
  const [, ancho] = consulta.get("spn")!.split(",").map(Number);
  assert.ok(-98.2063 + ancho! / 2 < -97, "el Golfo no entra en la imagen");
});

test("si nadie se va, el mapa llega", async () => {
  const respuesta = await pedirMapa(new AbortController().signal, async () => new Response(new Uint8Array([1, 2, 3]), { headers: { "Content-Type": "image/png" } }));
  assert.equal(respuesta.status, 200);
  assert.equal(respuesta.headers.get("Content-Type"), "image/png");
  assert.equal((await respuesta.arrayBuffer()).byteLength, 3);
});
