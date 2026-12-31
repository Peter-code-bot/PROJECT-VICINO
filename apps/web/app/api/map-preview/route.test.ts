/**
 * Si la persona se va antes de que llegue el mapa, tampoco se le sigue pidiendo a Apple.
 * Y a quien dice que acepta WebP se le manda el mapa ligero; a los demas, el PNG tal cual.
 */
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { afterEach, test } from "node:test";
import sharp from "sharp";
import { cargarReal, espia } from "../../../lib/pruebas/cargar-real";

const CLAVES = ["APPLE_MAPKIT_TEAM_ID", "APPLE_MAPKIT_KEY_ID", "APPLE_MAPKIT_PRIVATE_KEY"] as const;
const antes = CLAVES.map((clave) => [clave, process.env[clave]] as const);
afterEach(() => {
  for (const [clave, valor] of antes) {
    if (valor === undefined) delete process.env[clave];
    else process.env[clave] = valor;
  }
});

interface Extras { accept?: string; stubs?: Record<string, object>; globales?: Record<string, unknown> }

async function pedirMapa(signal: AbortSignal, alPedir: (init: RequestInit, url: string) => Promise<Response>, center: { lat: number; lng: number } | null = { lat: 19.04, lng: -98.2 }, extras: Extras = {}) {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  process.env.APPLE_MAPKIT_TEAM_ID = "EQUIPO";
  process.env.APPLE_MAPKIT_KEY_ID = "LLAVE";
  process.env.APPLE_MAPKIT_PRIVATE_KEY = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const { POST } = await cargarReal<typeof import("./route")>("app/api/map-preview/route.ts", {
    stubs: {
      "server-only": {},
      "@/lib/rate-limit": { enforce: async () => ({ ok: true }), getClientIp: () => "203.0.113.1", readHeavyRateLimit: null },
      ...extras.stubs,
    },
    globales: { fetch: (url: string, init: RequestInit) => alPedir(init, url), ...extras.globales },
  });
  return POST(new Request("https://vicino.invalid/api/map-preview", {
    method: "POST", signal, body: JSON.stringify({ center, theme: "light" }), headers: extras.accept ? { Accept: extras.accept } : {},
  }));
}

/** Un PNG de verdad que pesa, como el de Apple: muchos colores distintos. */
async function mapaDeApple(): Promise<Uint8Array<ArrayBuffer>> {
  let azar = 7;
  const puntos = Buffer.from(Array.from({ length: 320 * 180 * 3 }, () => (azar = (azar * 48271) % 2147483647) % 64));
  return new Uint8Array(await sharp(puntos, { raw: { width: 320, height: 180, channels: 3 } }).png().toBuffer());
}
const pedirCon = async (png: Uint8Array<ArrayBuffer>, extras: Extras) => {
  const respuesta = await pedirMapa(new AbortController().signal, async () => new Response(png, { headers: { "Content-Type": "image/png" } }), undefined, extras);
  return { tipo: respuesta.headers.get("Content-Type"), estado: respuesta.status, cache: respuesta.headers.get("Cache-Control"), bytes: new Uint8Array(await respuesta.arrayBuffer()) };
};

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

test("quien dice que acepta WebP recibe el mismo mapa, mas ligero", async () => {
  const png = await mapaDeApple();
  const { tipo, estado, cache, bytes } = await pedirCon(png, { accept: "image/webp,image/png" });
  assert.equal(estado, 200);
  assert.equal(tipo, "image/webp");
  assert.equal(cache, "private, no-store");
  const { format, width, height } = await sharp(bytes).metadata();
  assert.deepEqual({ format, width, height }, { format: "webp", width: 320, height: 180 });
  assert.ok(bytes.length < png.length, `${bytes.length} contra ${png.length}`);
});

test("quien no lo dice recibe el PNG de siempre: una pestaña abierta de antes y el mapa de un evento", async () => {
  const png = await mapaDeApple();
  for (const accept of [undefined, "*/*", "image/*", "image/png"]) {
    const { tipo, bytes } = await pedirCon(png, { accept });
    assert.equal(tipo, "image/png", String(accept));
    assert.deepEqual(bytes, png);
  }
});

test("si convertir falla, sale el PNG de siempre y queda reportado", async () => {
  const reportarError = espia<[unknown, { tags?: Record<string, unknown> }?]>();
  const roto = new Uint8Array([1, 2, 3]);
  const { tipo, estado, bytes } = await pedirCon(roto, { accept: "image/webp", stubs: { "@/lib/observability/reportar": { reportarError } } });
  assert.deepEqual([estado, tipo], [200, "image/png"]);
  assert.deepEqual(bytes, roto);
  assert.equal(reportarError.llamadas.length, 1);
  assert.deepEqual(reportarError.llamadas[0]![1]?.tags, { surface: "map_preview", step: "webp" });
});

test("si convertir pasa de un segundo, sale el PNG sin esperar mas", async () => {
  const png = await mapaDeApple(), plazos: number[] = [];
  const nuncaTermina = { timeout: () => nuncaTermina, webp: () => nuncaTermina, toBuffer: () => new Promise<never>(() => {}) };
  const { tipo, estado, bytes } = await pedirCon(png, {
    accept: "image/webp",
    stubs: { "@/lib/observability/reportar": { reportarError: () => {} }, sharp: { default: () => nuncaTermina } },
    // El reloj de la prueba no espera: anota el plazo y lo da por cumplido.
    globales: { setTimeout: (cumplir: () => void, ms: number) => { plazos.push(ms); return setTimeout(cumplir, 0); } },
  });
  assert.deepEqual(plazos, [1000]);
  assert.deepEqual([estado, tipo], [200, "image/png"]);
  assert.deepEqual(bytes, png);
});

test("si el WebP saliera mas pesado, se queda el PNG", async () => {
  const png = await mapaDeApple();
  const pesado = { timeout: () => pesado, webp: () => pesado, toBuffer: async () => Buffer.alloc(png.length + 1) };
  const { tipo, bytes } = await pedirCon(png, { accept: "image/webp", stubs: { sharp: { default: () => pesado } } });
  assert.equal(tipo, "image/png");
  assert.deepEqual(bytes, png);
});
