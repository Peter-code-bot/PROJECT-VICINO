/** El orden elegido en «Filtros» viaja en la dirección: es lo que lee la página para ordenar. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarPorProp, cargarReal, espia } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente } from "../../../lib/pruebas/pintar-cliente";

type Aplicar = (valor: object) => void;

async function direccionAlAplicar(sort: string | undefined, direccion = "q=mesa") {
  const pintor = pintorDeCliente();
  const push = espia<[string]>();
  const { SearchFilters } = await cargarReal<{ SearchFilters: (props: object) => unknown }>("app/(marketplace)/buscar/search-filters.tsx", {
    stubs: {
      react: { ...pintor.react, useCallback: (f: unknown) => f },
      "next/navigation": { useRouter: () => ({ push }), useSearchParams: () => new URLSearchParams(direccion) },
      "@/hooks/use-search-history": { useSearchHistory: () => ({ history: [], addQuery() {}, removeQuery() {}, clearAll() {} }) },
    },
    aislarEntrada: { reales: ["@/lib/university"] },
  });
  const pantalla = pintor.montar(SearchFilters, { initialQuery: "mesa", initialPosition: { lat: 19.0437, lng: -98.1987, radius: 10000 } });
  const [filtros] = buscarPorProp(pantalla.arbol(), "showSort", true);
  assert.ok(filtros, "los filtros");
  (filtros.onApply as Aplicar)({ categories: [], tipo: "", priceMin: "", priceMax: "", sort });
  return push.llamadas.map(([url]) => url);
}

test("«Más recientes» elegido con ubicación llega a la página", async () => {
  assert.deepEqual(await direccionAlAplicar("newest"), ["/buscar?q=mesa&sort=newest"]);
});

test("el orden de entrada no se escribe y borra el que hubiera", async () => {
  assert.deepEqual(await direccionAlAplicar(undefined, "q=mesa&sort=price_asc"), ["/buscar?q=mesa"]);
});
