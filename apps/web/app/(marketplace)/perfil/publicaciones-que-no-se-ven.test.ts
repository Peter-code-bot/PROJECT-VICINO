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
import { crearSupabaseFalso, type Fila } from "../../../lib/pruebas/supabase-falso";

type Modulo = typeof import("./profile-tabs");
type Publicacion = Parameters<Modulo["ProfileProducts"]>[0]["products"][number];

async function cuadricula(estatus: string | null, is_hidden = false): Promise<string> {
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
    slug: "pan", estatus, is_hidden, ventas_count: 0, product_categories: [],
  };
  return renderToStaticMarkup(createElement(ProfileProducts, { products: [pan], isVendedor: true }));
}

test("la agotada y la oculta lo dicen; la que se ve, no", async () => {
  assert.match(await cuadricula("agotado"), /aria-label="Publicación agotada"/);
  assert.match(await cuadricula("pausado"), /aria-label="Publicación oculta"/);
  assert.doesNotMatch(await cuadricula("disponible"), /aria-label="Publicación/);
});

test("la que está en revisión también lo dice, esté en el estatus que esté", async () => {
  assert.match(await cuadricula("disponible", true), /aria-label="Publicación en revisión"/);
  const enPausa = await cuadricula("pausado", true);
  assert.match(enPausa, /aria-label="Publicación en revisión"/);
  assert.doesNotMatch(enPausa, /Publicación oculta/, "una sola marca por foto");
});

test("ese dato llega con las publicaciones, también si la base no tiene todavía el orden propio", async () => {
  const usuario = { id: "00000000-0000-4000-8000-0000000000b1" };
  for (const sinOrden of [false, true]) {
    const pide = (url: URL, columna: string) => (url.searchParams.get("select") ?? "").split(",").includes(columna);
    const { cliente } = crearSupabaseFalso({
      usuario,
      tablas: { products_services: (url): Fila[] => [{ id: "p1", ...(pide(url, "is_hidden") && { is_hidden: true }) }] },
      errores: {
        products_services: (url) => sinOrden && pide(url, "sort_order")
          ? { status: 400, body: { code: "42703", message: "column does not exist", details: null, hint: null } }
          : undefined,
      },
    });
    const { getProfileSession } = await cargarReal<typeof import("../../../lib/profile-session-data")>("lib/profile-session-data.ts", {
      stubs: { "server-only": {}, "@/lib/supabase/server": {}, "@/lib/session-auth": {} },
    });
    const sesion = await getProfileSession("products", { supabase: cliente as never, user: usuario });
    assert.deepEqual(sesion?.value.map(({ is_hidden }) => is_hidden), [true]);
  }
});
