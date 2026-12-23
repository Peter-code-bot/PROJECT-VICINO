/**
 * En su propio perfil, quien vende distingue la publicación que nadie más ve.
 *
 * La cuadrícula solo marcaba las que están en pausa: una agotada, que tampoco se
 * ve, salía igual que las demás. Se pinta la cuadrícula real.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";

type Modulo = typeof import("./profile-tabs");
type Publicacion = Parameters<Modulo["ProfileProducts"]>[0]["products"][number];

async function cuadricula(estatus: string | null): Promise<string> {
  const { ProfileProducts } = await cargarReal<Modulo>("app/(marketplace)/perfil/profile-tabs.tsx", {
    stubs: {
      "@sentry/nextjs": sentryEspia(),
      "next/navigation": { useRouter: () => ({ push: () => undefined }), usePathname: () => "/perfil", useSearchParams: () => new URLSearchParams() },
      "./actions": { updateProductsOrder: async () => ({}) },
    },
    aislarEntrada: {
      reales: ["react", "@dnd-kit/core", "@dnd-kit/sortable", "@dnd-kit/utilities", "@vicino/shared", "@/lib/utils", "@/lib/price-mode", "@/lib/video-thumbnail", "next/link"],
    },
  });
  const pan: Publicacion = {
    id: "p1", titulo: "Pan de prueba", precio: 50, modo_precio: "fijo", imagen_principal: null, categoria: "comida",
    slug: "pan", estatus, ventas_count: 0, product_categories: [],
  };
  return renderToStaticMarkup(createElement(ProfileProducts, { products: [pan], isVendedor: true }));
}

test("la agotada y la oculta lo dicen; la que se ve, no", async () => {
  assert.match(await cuadricula("agotado"), /aria-label="Publicación agotada"/);
  assert.match(await cuadricula("pausado"), /aria-label="Publicación oculta"/);
  assert.doesNotMatch(await cuadricula("disponible"), /aria-label="Publicación/);
});
