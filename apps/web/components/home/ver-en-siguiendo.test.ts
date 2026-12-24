/**
 * En «Siguiendo», guardar, escribir y ver van en un renglón. «Ver producto» no cabía en un teléfono de 390 px o menos: se
 * partía dentro del botón y a 360 px se salía del margen. Y una renta o un servicio no son un producto. A 320 px, los
 * tres solo caben juntos, y «Ver», sin su flecha y con menos margen: si no, se salía de la tarjeta. Con «Guardado», que
 * es más largo, sobran 6 px.
 */
import "../../lib/vidrio/pruebas/sin-server-only.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { StorePost } from "@/components/home/store-post";

test("el botón que abre la publicación es corto, no se parte y dice cuál abre", () => {
  const html = renderToStaticMarkup(createElement(StorePost, {
    id: "11111111-1111-4111-8111-111111111111", href: "/inmuebles/cuarto", storeId: "v1", store: "Ana", letter: "A", tier: "nuevo", verificada: false,
    cat: "Inmuebles", when: "hoy", title: "Cuarto amueblado", price: 3500, unidadPrecio: "mes", rating: 0, count: 0, imgLabel: "Cuarto amueblado",
  }));
  const [, atributos = "", dice = ""] = /<a ([^>]*)>([^<]*)<svg[^>]*lucide-arrow-right/.exec(html.slice(html.indexOf("<footer"))) ?? [];
  assert.equal(dice, "Ver");
  assert.match(atributos, /href="\/inmuebles\/cuarto"/);
  assert.match(atributos, /aria-label="Ver Cuarto amueblado"/);
  assert.match(atributos, /class="[^"]*\bshrink-0\b[^"]*\bwhitespace-nowrap\b/);
  const flecha = /<svg[^>]*class="([^"]*lucide-arrow-right[^"]*)"/.exec(html)?.[1] ?? "";
  assert.match(flecha, /(^| )hidden min-\[360px\]:block( |$)/);
  assert.match(atributos, /class="[^"]*(^| )px-3 min-\[360px\]:px-4( |")/);
  assert.match(html, /<footer[^>]*><div class="flex items-center min-\[360px\]:gap-2">/);
});
