/** En la dirección de /buscar y /mapa, un punto lleva tres decimales: los mismos que se guardan. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal, sentryEspia } from "../pruebas/cargar-real";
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
