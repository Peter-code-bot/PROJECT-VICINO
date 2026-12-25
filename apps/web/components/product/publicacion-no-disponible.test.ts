/**
 * El enlace de algo que ya se vendió decía «404 · La página que buscas no existe»,
 * con el inicio como única salida. Se pinta la pantalla real.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal } from "../../lib/pruebas/cargar-real";

async function pantalla(ruta: string) {
  const { default: NoDisponible } = await cargarReal<{ default: ComponentType }>("app/(marketplace)/[categoria]/[slug]/not-found.tsx", {
    stubs: { "next/navigation": { usePathname: () => ruta } },
  });
  const html = renderToStaticMarkup(createElement(NoDisponible));
  return {
    texto: html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(),
    enlaces: [...html.matchAll(/<a [^>]*href="([^"]+)"[^>]*>([^<]+)</g)].map(([, href, nombre]) => [nombre, href]),
  };
}

test("dice que ya no está disponible y ofrece buscar en su categoría o volver al inicio", async () => {
  const { texto, enlaces } = await pantalla("/hogar/taza-de-barro-c2871c");
  assert.match(texto, /Esta publicación ya no está disponible Quizá ya se vendió o la quitaron\. Busca otras parecidas\./);
  assert.doesNotMatch(texto, /404|no existe/);
  assert.deepEqual(enlaces, [["Buscar parecidas", "/buscar?category=hogar"], ["Volver al inicio", "/"]]);
});

test("con una categoría que no existe, busca en todo", async () => {
  assert.deepEqual((await pantalla("/login/taza")).enlaces[0], ["Buscar parecidas", "/buscar"]);
});
