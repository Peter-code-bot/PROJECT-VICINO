/**
 * A dónde llevan los enlaces del inicio.
 *
 * «Explorar mapa», el botón que sale cuando no hay vendedores cerca, abría el
 * buscador, que usa la misma ubicación y tampoco tenía resultados.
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

test("«Ver más» de «Recientes» abre el buscador en el mismo orden, por fecha", async () => {
  const { HomeSession } = await cargarReal<{ HomeSession: ComponentType<{ ranking: ReactNode }> }>("app/(marketplace)/home-session.tsx", {
    stubs: {
      "next/navigation": { useSearchParams: () => new URLSearchParams() },
      "@/components/auth/auth-link": { default: (props: object) => createElement("a", props) },
      "@/components/layout/session-data-provider": {
        SessionScroll: () => null,
        DataRetry: () => null,
        useLocationScope: () => null,
        useSessionData: () => ({ data: datos, error: null, retry: () => undefined, updatedAt: 0 }),
      },
      "@/components/home/home-category-order": { HomeCategoryOrder: ({ recent }: { recent: ReactNode }) => recent },
    },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/utils", "@/lib/session-scope", "@/lib/university", "@/lib/catalogo/estado-consulta"] },
  });
  const [, atributos = ""] = /<a ([^>]*)>Ver más/.exec(renderToStaticMarkup(createElement(HomeSession, { ranking: null }))) ?? [];
  assert.match(atributos, /href="\/buscar\?sort=newest"/);
});

test("el mapa se pide con la página cuando el servidor ya trae la zona, no desde la pantalla de espera", async () => {
  const vistos: Array<Record<string, unknown>> = [];
  const pintar = async (semilla?: object) => {
    const { HomeSession } = await cargarReal<{ HomeSession: ComponentType<{ ranking: ReactNode; seed?: object }> }>("app/(marketplace)/home-session.tsx", {
      stubs: {
        "next/navigation": { useSearchParams: () => new URLSearchParams() },
        "@/components/layout/session-data-provider": {
          SessionScroll: () => null,
          DataRetry: () => null,
          useLocationScope: () => null,
          useSessionData: (_clave: string, seed?: { value: object }) => ({ data: seed?.value ?? null, error: null, retry: () => undefined, updatedAt: 0 }),
        },
        "@/components/auth/auth-link": { default: (props: object) => createElement("a", props) },
        "@/components/map/location-map-preview": { LocationMapPreview: (props: Record<string, unknown>) => { vistos.push(props); return null; } },
      },
      aislarEntrada: { reales: ["@vicino/shared", "@/lib/utils", "@/lib/session-scope", "@/lib/university", "@/lib/catalogo/estado-consulta"] },
    });
    renderToStaticMarkup(createElement(HomeSession, { ranking: null, seed: semilla }));
  };
  await pintar();
  await pintar({ value: { ...datos, userLat: 19.043, userLng: -98.198 }, renderId: "r", key: "k" });
  assert.deepEqual(vistos.map(({ initialPosition, conLaPagina }) => ({ initialPosition, conLaPagina })), [
    { initialPosition: null, conLaPagina: false },
    { initialPosition: { lat: 19.043, lng: -98.198 }, conLaPagina: true },
  ]);
});
