/**
 * En la tienda, una publicación sin foto era un «📷»: ni qué es ni cuánto cuesta. Y con
 * foto, quien usa lector de pantalla no oía el precio. Se pinta la cuadrícula real.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal } from "../../../lib/pruebas/cargar-real";

async function cuadro(cambios: object) {
  const { ProfileProducts } = await cargarReal<{ ProfileProducts: ComponentType<{ products: object[]; isVendedor: boolean }> }>("app/(marketplace)/perfil/profile-tabs.tsx", {
    stubs: { "next/image": { default: () => null }, "next/navigation": { useRouter: () => ({}), usePathname: () => "/vendedor/v1", useSearchParams: () => new URLSearchParams() } },
    aislarEntrada: {
      reales: [
        "react", "next/link", "@dnd-kit/core", "@dnd-kit/sortable", "@dnd-kit/utilities", "@vicino/shared", "@/lib/utils", "@/lib/price-mode",
        "@/lib/precio/unidad-del-precio", "@/lib/video-thumbnail", "@/components/product/foto-publicacion",
      ],
    },
  });
  const taza = {
    id: "p1", titulo: "Taza de barro", precio: 90, modo_precio: "precio", unidad_precio: "pieza", imagen_principal: null, categoria: "hogar",
    slug: "taza", estatus: "disponible", ventas_count: 0, product_categories: [], ...cambios,
  };
  const html = renderToStaticMarkup(createElement(ProfileProducts, { products: [taza], isVendedor: false }));
  return { nombre: /<a [^>]*aria-label="([^"]*)"/.exec(html)?.[1], visto: html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() };
}

test("sin foto, el cuadro dice qué es y cuánto cuesta", async () => {
  const { nombre, visto } = await cuadro({});
  assert.match(visto, /Taza de barro \$90\/pieza/);
  assert.equal(visto.split("$").length, 2, "el precio, una sola vez");
  assert.equal(nombre, "Taza de barro, $90/pieza");
  assert.match((await cuadro({ precio: null, modo_precio: "cotizacion" })).visto, /Taza de barro Cotización/);
});

test("con foto se ve igual que siempre, y el enlace también dice título y precio", async () => {
  const { nombre, visto } = await cuadro({ imagen_principal: "https://fotos.test/taza.jpg" });
  assert.doesNotMatch(visto, /Taza de barro/);
  assert.equal(nombre, "Taza de barro, $90/pieza");
});

test("en el perfil propio, el enlace sigue diciendo que nadie más la ve", async () => {
  assert.equal((await cuadro({ estatus: "agotado" })).nombre, "Taza de barro, $90/pieza, Publicación agotada");
});
