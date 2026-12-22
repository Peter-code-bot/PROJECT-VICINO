/**
 * «Explorar mapa», el botón que sale cuando no hay vendedores cerca, abre el mapa.
 * Abría el buscador, que usa la misma ubicación y tampoco tenía resultados.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal } from "../../lib/pruebas/cargar-real";

const datos = {
  feed: "parati", user: { id: "u1" }, categoryCarousels: [], universityCarousels: [], all: [],
  showGeoEmptyState: true, feedResultado: { failure: null }, cercaDeTiResultado: { products: [], error: null },
};

test("sin vendedores cerca, «Explorar mapa» lleva al mapa", async () => {
  const { HomeSession } = await cargarReal<{ HomeSession: ComponentType<{ ranking: ReactNode }> }>("app/(marketplace)/home-session.tsx", {
    stubs: {
      "next/navigation": { useSearchParams: () => new URLSearchParams() },
      "@/components/layout/session-data-provider": {
        SessionScroll: () => null,
        DataRetry: () => null,
        useLocationScope: () => null,
        useSessionData: () => ({ data: datos, error: null, retry: () => undefined, updatedAt: 0 }),
      },
      "@/components/auth/auth-link": { default: (props: object) => createElement("a", props) },
      "@/components/home/home-category-order": { HomeCategoryOrder: ({ empty }: { empty: ReactNode }) => empty },
    },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/utils", "@/lib/session-scope", "@/lib/university", "@/lib/catalogo/estado-consulta"] },
  });
  const [, atributos = ""] = /<a ([^>]*)>Explorar mapa/.exec(renderToStaticMarkup(createElement(HomeSession, { ranking: null }))) ?? [];
  assert.match(atributos, /href="\/mapa"/);
});
