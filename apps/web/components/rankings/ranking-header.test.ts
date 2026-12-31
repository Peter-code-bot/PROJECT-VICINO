/** Lo que la cabecera de /rankings promete: «cerca de ti» solo a quien dio su zona. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal } from "../../lib/pruebas/cargar-real";

type Cabecera = typeof import("./ranking-header");

async function parrafos(props: { cercaDeTi?: boolean; zona?: string | null }) {
  const { RankingHeader } = await cargarReal<Cabecera>("components/rankings/ranking-header.tsx", {
    stubs: { "next/navigation": { useRouter: () => ({}), useSearchParams: () => new URLSearchParams() } },
  });
  const html = renderToStaticMarkup(createElement(RankingHeader, { categories: [], periods: [], currentCategoryId: undefined, currentPeriod: "2026-12", ...props }));
  return [...html.matchAll(/<p[^>]*>(.*?)<\/p>/g)].map(([, texto]) => texto!.replaceAll("<!-- -->", ""));
}

test("con zona propia dice «cerca de ti»; sin ella, de qué zona es, si la sabe", async () => {
  assert.deepEqual(await parrafos({ cercaDeTi: true }), ["Top de vendedores cerca de ti, mes con mes."]);
  assert.deepEqual(await parrafos({ zona: "Puebla centro" }), ["Top de vendedores", "Zona: Puebla centro"]);
  assert.deepEqual(await parrafos({}), ["Top de vendedores"]);
});
