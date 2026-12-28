import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal } from "../pruebas/cargar-real";
import { MapPreviewCache, mapPreviewCache, type MapPreviewInput } from "./map-preview-cache";
import { guionMapaTemprano, tomarMapaTemprano, type MapaTemprano } from "./mapa-temprano";

type Tema = MapPreviewInput["theme"];
interface Pieza { hidden: boolean; src?: string }
interface Pedido { url: string; init: RequestInit; contestar: (respuesta: Response) => void }

const PUEBLA = { lat: 19.043, lng: -98.198 };
const png = (bytes = 4, tipo = "image/png"): Response => new Response(new Uint8Array(bytes).fill(1), { headers: { "Content-Type": tipo } });
/** Deja correr las promesas encadenadas de fetch, blob y pintado. */
const asentar = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve(); await new Promise(listo => setTimeout(listo, 5)); };

let ventana: { vicinoMapa?: MapaTemprano | null };
let navegador: { connection?: { effectiveType?: string; saveData?: boolean } };
/** Lo que tardó en empezar a llegar la página, o null si el navegador no lo dice. */
let respuestaMs: number | null;
let pedidos: Pedido[], creadas: string[], soltadas: string[];
let imagen: Pieza & { removeAttribute: (nombre: string) => void }, espera: Pieza;
let previa: PropertyDescriptor | undefined;

/** Un fetch que se corta como el del navegador y contesta cuando la prueba lo dice. */
const pedir = ((url: string, init: RequestInit) => new Promise<Response>((contestar, cortar) => {
  init.signal?.addEventListener("abort", () => cortar(new DOMException("cortada", "AbortError")), { once: true });
  pedidos.push({ url, init, contestar });
})) as unknown as typeof fetch;
const urls = {
  createObjectURL: (): string => { const url = `blob:mapa-${creadas.length + 1}`; creadas.push(url); return url; },
  revokeObjectURL: (url: string): void => { soltadas.push(url); },
};

const rendimiento = () => ({
  getEntriesByType: (que: string) => (que === "navigation" && respuestaMs !== null ? [{ requestStart: 40, responseStart: 40 + respuestaMs }] : []),
});

/** Ejecuta el guion como lo haria el navegador al leer la pagina. */
function leerPagina(center: MapPreviewInput["center"], tema: Tema = "light"): void {
  const documento = {
    documentElement: { getAttribute: (nombre: string) => (nombre === "data-theme" ? tema : null) },
    currentScript: { previousElementSibling: { querySelector: (que: string) => (que === "img" ? imagen : null) } },
  };
  new Function("window", "document", "navigator", "fetch", "URL", "performance", guionMapaTemprano(center))(ventana, documento, navegador, pedir, urls, rendimiento());
}
const cache = (): MapPreviewCache => new MapPreviewCache({
  fetch: pedir, createURL: urls.createObjectURL, revokeURL: urls.revokeObjectURL, now: () => Date.now(), adelantada: tomarMapaTemprano,
});
const cuerpo = (center: MapPreviewInput["center"], theme: Tema = "light"): MapPreviewInput => ({ center, theme });

beforeEach(() => {
  ventana = {}; navegador = {}; respuestaMs = 120; pedidos = []; creadas = []; soltadas = [];
  espera = { hidden: false };
  imagen = Object.assign({ hidden: true, removeAttribute(nombre: string) { if (nombre === "src") delete imagen.src; } }, { nextElementSibling: espera });
  previa = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: ventana });
});
afterEach(() => {
  if (previa) Object.defineProperty(globalThis, "window", previa);
  else Reflect.deleteProperty(globalThis, "window");
});

test("la pagina pide exactamente lo que pediria la cache al arrancar la app", async () => {
  for (const center of [PUEBLA, null]) for (const theme of ["light", "dark"] as const) {
    ventana.vicinoMapa = undefined; pedidos = [];
    leerPagina(center, theme);
    const sinAdelanto = new MapPreviewCache({ fetch: pedir, createURL: urls.createObjectURL, revokeURL: urls.revokeObjectURL, now: () => Date.now() });
    const normal = sinAdelanto.load("zona", cuerpo(center, theme));
    assert.equal(pedidos.length, 2);
    const [temprano, deSiempre] = pedidos.map(({ url, init }) => ({ url, method: init.method, headers: init.headers, body: init.body, cache: init.cache }));
    assert.deepEqual(temprano, deSiempre);
    assert.equal(new Headers(temprano!.headers).get("Accept"), "image/webp,image/png", "sin decirlo, el servidor manda el PNG pesado");
    sinAdelanto.clear(); await assert.rejects(normal);
  }
});

test("pinta el mapa en cuanto llega, sin esperar a la app", async () => {
  leerPagina(PUEBLA);
  assert.equal(imagen.hidden, true); assert.equal(espera.hidden, false);
  pedidos[0]!.contestar(png()); await asentar();
  assert.equal(imagen.src, "blob:mapa-1"); assert.equal(imagen.hidden, false); assert.equal(espera.hidden, true);
});

test("el mapa ligero en WebP sirve igual, adelantado o pedido por la app", async () => {
  leerPagina(PUEBLA); pedidos[0]!.contestar(png(4, "image/webp")); await asentar();
  assert.equal(imagen.src, "blob:mapa-1"); assert.equal(imagen.hidden, false);
  const mapas = cache(); await mapas.load("zona", cuerpo(PUEBLA));
  const otra = mapas.load("mexico", cuerpo(null));
  pedidos[1]!.contestar(png(4, "image/webp"));
  assert.equal(await otra, "blob:mapa-2"); mapas.clear();
});

test("la app toma esa misma imagen y no paga otra", async () => {
  leerPagina(PUEBLA); pedidos[0]!.contestar(png()); await asentar();
  const mapas = cache();
  assert.equal(await mapas.load("zona", cuerpo(PUEBLA)), "blob:mapa-1");
  assert.deepEqual(mapas.snapshot("zona"), { url: "blob:mapa-1", status: "ready" });
  assert.equal(pedidos.length, 1); assert.deepEqual(creadas, ["blob:mapa-1"]);
  mapas.clear(); assert.deepEqual(soltadas, ["blob:mapa-1"], "la imagen se suelta una vez");
});

test("la cache que usa la app es la que toma la imagen: si no, cada visita pagaria dos", async () => {
  leerPagina(PUEBLA); pedidos[0]!.contestar(png()); await asentar();
  const deVerdad = globalThis.fetch; let otras = 0;
  globalThis.fetch = (async () => { otras++; return png(); }) as typeof fetch;
  try {
    assert.equal(await mapPreviewCache.load("zona", cuerpo(PUEBLA)), "blob:mapa-1"); assert.equal(otras, 0);
  } finally { globalThis.fetch = deVerdad; mapPreviewCache.clear(); }
});

test("el guion va pegado al enlace, con la imagen y su hueco donde los busca", async () => {
  Reflect.deleteProperty(globalThis, "window"); // asi pinta el servidor
  const { LocationMapPreview } = await cargarReal<{ LocationMapPreview: ComponentType<{ initialPosition: object; conLaPagina?: boolean }> }>("components/map/location-map-preview.tsx", {
    stubs: {
      "next-themes": { useTheme: () => ({ resolvedTheme: undefined }) },
      "@/components/auth/auth-link": { default: ({ href, children }: { href: string; children: ReactNode }) => createElement("a", { href }, children) },
      "@/components/home/zone-card": { ZoneCard: () => null },
    },
  });
  const pintar = (conLaPagina: boolean): string => renderToStaticMarkup(createElement(LocationMapPreview, { initialPosition: { lat: 19.04312, lng: -98.19817 }, conLaPagina }));
  assert.match(pintar(true), /<a [^>]*><img [^>]*hidden=""[^>]*\/><div /);
  assert.ok(pintar(true).includes(`</div></a><script type="text/javascript">${guionMapaTemprano(PUEBLA)}</script>`));
  assert.ok(!pintar(false).includes("<script"));
});

test("si la app arranca con la peticion en camino, la espera en vez de repetirla", async () => {
  leerPagina(null);
  const mapas = cache(), carga = mapas.load("mexico", cuerpo(null));
  assert.equal(mapas.snapshot("mexico").status, "pending");
  pedidos[0]!.contestar(png());
  assert.equal(await carga, "blob:mapa-1"); assert.equal(pedidos.length, 1);
  assert.equal(imagen.src, undefined, "desde que la app la toma, la pinta React");
  mapas.clear();
});

test("si la app iba a pedir otra cosa, corta la adelantada, quita lo pintado y pide la suya", async () => {
  leerPagina(PUEBLA, "light"); pedidos[0]!.contestar(png()); await asentar();
  const mapas = cache(), carga = mapas.load("zona", cuerpo(PUEBLA, "dark"));
  await asentar();
  assert.equal(imagen.hidden, true); assert.equal(imagen.src, undefined); assert.equal(espera.hidden, false);
  assert.deepEqual(soltadas, ["blob:mapa-1"]);
  assert.equal(pedidos.length, 2); assert.equal(pedidos[1]!.init.body, JSON.stringify(cuerpo(PUEBLA, "dark")));
  pedidos[1]!.contestar(png()); assert.equal(await carga, "blob:mapa-2");
  mapas.clear();
});

test("una respuesta que no es el mapa cuenta como el fallo de siempre: ni se pinta ni se repite sola", async () => {
  for (const mala of [
    () => new Response("espera", { status: 429, headers: { "Content-Type": "application/json" } }),
    () => new Response("<html>", { headers: { "Content-Type": "text/html" } }),
    () => png(4, "image/svg+xml"),
    () => png(0),
    () => png(2 * 1024 * 1024 + 1),
  ]) {
    ventana.vicinoMapa = undefined; pedidos = [];
    leerPagina(PUEBLA); pedidos[0]!.contestar(mala()); await asentar();
    assert.equal(imagen.hidden, true);
    const mapas = cache();
    await assert.rejects(mapas.load("zona", cuerpo(PUEBLA)));
    assert.equal(mapas.snapshot("zona").status, "error"); assert.equal(pedidos.length, 1);
    const reintento = mapas.load("zona", cuerpo(PUEBLA), true);
    assert.equal(pedidos.length, 2, "el boton Reintentar si pide otra");
    pedidos[1]!.contestar(png()); await reintento; mapas.clear();
  }
  assert.deepEqual(creadas.length, 5);
});

test("cambiar de zona con la adelantada en camino la corta y no deja imagen", async () => {
  leerPagina(PUEBLA);
  const mapas = cache(), carga = mapas.load("zona", cuerpo(PUEBLA));
  mapas.clear(); await assert.rejects(carga);
  assert.equal(pedidos[0]!.init.signal!.aborted, true);
  await asentar(); assert.deepEqual(creadas, []); assert.equal(imagen.hidden, true);
});

test("la adelantada sirve una sola vez: la siguiente zona se pide normal", async () => {
  leerPagina(PUEBLA); pedidos[0]!.contestar(png()); await asentar();
  const mapas = cache(); await mapas.load("zona", cuerpo(PUEBLA));
  const otra = mapas.load("mexico", cuerpo(null));
  assert.equal(pedidos.length, 2); pedidos[1]!.contestar(png());
  assert.equal(await otra, "blob:mapa-2"); mapas.clear();
});

test("con una red muy lenta no se adelanta: la imagen le quitaria red al codigo de la app", async () => {
  for (const lenta of ["slow-2g", "2g"]) {
    navegador = { connection: { effectiveType: lenta } }; pedidos = [];
    leerPagina(PUEBLA);
    assert.equal(pedidos.length, 0, lenta);
    const mapas = cache(), carga = mapas.load("zona", cuerpo(PUEBLA));
    assert.equal(pedidos.length, 1, "la app lo pide al arrancar, como siempre");
    pedidos[0]!.contestar(png()); await carga; mapas.clear();
  }
  // Safari no dice como es la red; Firefox dice el tipo, pero no la velocidad.
  for (const connection of [{ effectiveType: "4g" }, { effectiveType: "3g" }, {}, undefined]) {
    navegador = { connection }; ventana.vicinoMapa = undefined; pedidos = [];
    leerPagina(PUEBLA); assert.equal(pedidos.length, 1);
  }
});

test("Safari no dice como es la red: manda lo que tardo en llegar la pagina", () => {
  const adelanta = (ms: number | null, connection?: { effectiveType?: string }): boolean => {
    respuestaMs = ms; navegador = { connection }; ventana.vicinoMapa = undefined; pedidos = [];
    leerPagina(PUEBLA);
    return pedidos.length === 1;
  };
  // 4G normal son 165 ms de ida y vuelta y «Slow 4G», 562, mas lo que tarde el servidor. Un «2g» empieza en 1,400.
  assert.deepEqual([165, 562, 1400, 1401, 2000].map((ms) => adelanta(ms)), [true, true, true, false, false]);
  assert.equal(adelanta(null), true, "si tampoco lo dice, como antes");
  assert.equal(adelanta(2000, { effectiveType: "3g" }), true, "donde el navegador si dice la red, manda eso");
});

test("quien pidio ahorrar datos no baja el mapa por adelantado", () => {
  navegador = { connection: { effectiveType: "4g", saveData: true } };
  leerPagina(PUEBLA);
  assert.equal(pedidos.length, 0);
});

test("un navegador donde el guion no puede correr se queda como antes", () => {
  const roto = { documentElement: { getAttribute: () => null }, currentScript: null };
  assert.doesNotThrow(() => new Function("window", "document", "navigator", "fetch", "URL", guionMapaTemprano(null))(ventana, roto, navegador, pedir, urls));
  assert.equal(pedidos.length, 0); assert.equal(tomarMapaTemprano("{}", new AbortController().signal), null);
});
