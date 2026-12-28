/**
 * «Lo más cercano fuera de tu zona», debajo del aviso de zona vacía del inicio:
 * publicaciones que ya se pueden ver, cada una con su distancia aproximada.
 *
 * El primer import resuelve "server-only", que no existe fuera de Next: va antes que lo demás.
 */
import "../../lib/vidrio/pruebas/sin-server-only.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { FueraDeTuZona } from "@/components/home/fuera-de-tu-zona";
import type { ConsultaCercanosResult, NearbyProduct } from "@/lib/geo/consulta-cercanos";

const publicada = (n: number, distance_meters: number): NearbyProduct => ({
  id: `11111111-1111-4111-8111-11111111111${n}`, titulo: `Cosa ${n}`, slug: `cosa-${n}`, precio: 6000, modo_precio: "precio", unidad_precio: "mes",
  imagen_principal: null, categoria: "servicios", tipo_entrega: "acordar", distance_meters,
  vendedor_nombre: "Ana", vendedor_trust: "nuevo", vendedor_rating: 0, vendedor_reviews: 0, product_categories: [],
});

const router = { refresh() {}, push() {}, replace() {}, prefetch() {}, back() {}, forward() {} };
const pintar = (resultado?: ConsultaCercanosResult) => renderToStaticMarkup(
  createElement(AppRouterContext.Provider, { value: router as never }, createElement(FueraDeTuZona, { resultado })));

test("cada publicación dice a cuántos kilómetros queda, sin decimales: la distancia se mide a su zona, no a su punto", () => {
  const html = pintar({ products: [publicada(1, 1200), publicada(2, 12_300), publicada(3, 400)] });
  assert.match(html, /<h2[^>]*>Lo más cercano fuera de tu zona<\/h2>/);
  assert.deepEqual([...html.matchAll(/A unos [\d.]+ k?m/g)].map(String), ["A unos 1 km", "A unos 12 km", "A unos 1 km"]);
  for (const n of [1, 2, 3]) assert.ok(html.includes(`Cosa ${n}`));
  assert.match(html, />\$6,000<span[^>]*>\/mes</, "la tarjeta es la misma de «Cerca de ti»");
});

test("sin nada que enseñar no sale, tampoco con lo guardado de antes; si falló, lo dice y se reintenta", () => {
  assert.equal(pintar({ products: [] }), "");
  assert.equal(pintar(undefined), "");
  const html = pintar({ products: [], error: "x" });
  assert.match(html, /role="alert"/);
  assert.match(html, /No pudimos cargar lo más cercano fuera de tu zona\./);
  assert.match(html, /Reintentar/);
});
