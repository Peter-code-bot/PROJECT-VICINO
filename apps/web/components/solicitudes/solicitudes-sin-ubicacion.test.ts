/** Sin ubicación, Solicitudes no puede enseñar nada: decía «Activa tu ubicación» y no daba con qué. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal } from "../../lib/pruebas/cargar-real";

test("sin ubicación se puede activar ahí mismo, y dice para qué", async () => {
  const { SolicitudesFeed } = await cargarReal<typeof import("./solicitudes-feed")>("components/solicitudes/solicitudes-feed.tsx", {
    stubs: {
      "next/navigation": { usePathname: () => "/", useSearchParams: () => new URLSearchParams("feed=solicitudes"), useRouter: () => ({}) },
      "@/components/auth/auth-link": { default: () => null },
      "@/components/layout/session-data-provider": { useSessionUI: (_: string, inicial: unknown) => [inicial, () => {}] },
      "@/components/shared/filtro-categorias-drawer": { FiltroCategoriasDrawer: () => null },
      "@/hooks/use-request-return-scroll": { useRequestReturnScroll: () => () => {} },
      glisse: { Button: () => null, SegmentedControl: () => null },
      "./create-request-drawer": { CreateRequestDrawer: () => null },
    },
  });
  const html = renderToStaticMarkup(createElement(SolicitudesFeed, { userLat: null, userLng: null, radiusMeters: 5000, userId: "yo" }));
  assert.match(html, /<button[^>]*>(?:<[^>]*>)*Activar ubicación/);
  assert.match(html, /Para ver lo que piden cerca de ti, necesitamos saber dónde estás\./);
});
