/** En la dirección de /buscar y /mapa, un punto lleva tres decimales: los mismos que se guardan. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarPorProp, cargarReal, sentryEspia } from "../pruebas/cargar-real";
import { pintorDeCliente } from "../pruebas/pintar-cliente";
import { queryFromMapParams } from "./publication-map";
import { direccionConPuntoRedondeado, ponerPunto } from "./punto-en-direccion";

test("un punto se escribe con tres decimales", () => {
  const params = new URLSearchParams("q=pan&lat=1");
  ponerPunto(params, { lat: 19.043712, lng: -98.2 });
  assert.equal(params.toString(), "q=pan&lat=19.044&lng=-98.2");
});

test("un enlace con más decimales se cambia por el mismo con tres, y lo demás queda igual", () => {
  assert.equal(
    direccionConPuntoRedondeado("/buscar", { q: "pan dulce", category: "comida", lat: "19.04371", lng: "-98.19872", radio: "5000", page: "3", nada: undefined }),
    "/buscar?q=pan+dulce&category=comida&lat=19.044&lng=-98.199&radio=5000&page=3",
  );
  assert.equal(direccionConPuntoRedondeado("/mapa", { lat: ["19.04371", "19.04372"], lng: "-98.2" }), "/mapa?lat=19.044&lat=19.044&lng=-98.2");
});

test("lo que ya va con tres decimales o no es un número no se toca", () => {
  for (const params of [{}, { q: "19.04371" }, { lat: "19.044", lng: "-98.199" }, { lat: "19.0400", lng: "-98.2000" }, { lat: "", lng: "abc" }]) {
    assert.equal(direccionConPuntoRedondeado("/buscar", params), null, JSON.stringify(params));
  }
});

/** A dónde manda la pantalla, o «se queda». */
async function abrir(ruta: "buscar" | "mapa", params: Record<string, string>) {
  const { default: Pagina } = await cargarReal<{ default: (props: { searchParams: Promise<object> }) => Promise<unknown> }>(`app/(marketplace)/${ruta}/page.tsx`, {
    stubs: {
      "@sentry/nextjs": sentryEspia(),
      "next/headers": { cookies: async () => ({ get: () => undefined }) },
      "next/navigation": { redirect: (destino: string) => { throw new Error(`va a ${destino}`); } },
      "@/lib/publication-map-feature": { isPublicationMapEnabled: () => true },
      "@/lib/supabase/server": { createClient: async () => { throw new Error("se queda"); } },
    },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/geo/punto-en-direccion", "@/lib/geo/location-storage", "@/lib/geo/radius", "@/lib/geo/publication-map"] },
  });
  return Pagina({ searchParams: Promise.resolve(params) }).then(() => "se queda", (error: Error) => error.message);
}

test("/buscar y /mapa abren el enlace viejo con el punto redondeado, antes de pedir nada", async () => {
  for (const ruta of ["buscar", "mapa"] as const) {
    assert.equal(await abrir(ruta, { q: "pan", lat: "19.0437", lng: "-98.1987" }), `va a /${ruta}?q=pan&lat=19.044&lng=-98.199`);
    assert.equal(await abrir(ruta, { q: "pan", lat: "19.044", lng: "-98.199" }), "se queda");
  }
});

test("al filtrar por cercanía, el mapa escribe tres decimales en su dirección y en el enlace a la búsqueda", async () => {
  const { react, montar } = pintorDeCliente();
  const direcciones: string[] = [];
  const { MapExplorer } = await cargarReal<{ MapExplorer: (props: object) => unknown }>("app/(marketplace)/mapa/map-explorer.tsx", {
    stubs: {
      react: { ...react, useId: () => "zonas", useMemo: (crear: () => unknown) => crear() },
      "@/components/layout/session-data-provider": { useSessionUI: (_clave: string, inicial: unknown) => (react.useState as (valor: unknown) => unknown)(inicial) },
      "@/hooks/use-publication-coverage": { usePublicationCoverage: () => ({ data: null, center: null, contextKey: "", pending: false, error: null }) },
      "@/hooks/use-coverage-listings": { useCoverageListings: () => ({}) },
    },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/geo/publication-map", "@/lib/geo/map-coverage", "@/lib/geo/punto-en-direccion"] },
    globales: { window: { location: { pathname: "/mapa", search: "" }, history: { state: null, replaceState: (_estado: unknown, _titulo: string, url: string) => { direcciones.push(url); } } } },
  });
  const mapa = montar(MapExplorer, { initialQuery: queryFromMapParams({}, null, 5_000), initialCenter: { lat: 19.04371, lng: -98.19872 }, viewerScope: "visita" });
  const filtrar = buscarPorProp(mapa.arbol(), "multipleCategories", true)[0]?.onApply as (valor: object) => void;
  filtrar({ categories: [], tipo: "", priceMin: "", priceMax: "", nearby: true, radiusMeters: 5_000 });
  assert.deepEqual(direcciones, ["/mapa?lat=19.044&lng=-98.199&radio=5000"]);
  assert.equal(buscarPorProp(mapa.arbol(), "data-interaccion-control", "ver_busqueda")[0]?.href, "/buscar?lat=19.044&lng=-98.199&radio=5000");
});
