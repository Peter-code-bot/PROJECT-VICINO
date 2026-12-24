/**
 * En una tarjeta angosta, la etiqueta de «Belleza y Cuidado Personal» ocupa tres renglones y llega hasta el corazón. El
 * corazón queda encima, para que tocarlo guarde y no abra la publicación, y solo encima de lo de su propia tarjeta.
 */
import "../../lib/vidrio/pruebas/sin-server-only.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ProductCard } from "@/components/product/product-card";

test("el corazón queda por encima de la etiqueta de la categoría, sin salirse de su tarjeta", () => {
  const html = renderToStaticMarkup(createElement(ProductCard, {
    id: "11111111-1111-4111-8111-111111111111", titulo: "Uñas acrílicas", precio: 250, imagen: null, categoria: "servicios-belleza", slug: "unas",
    vendedor: { nombre: "Ana", trust_level: "nuevo", is_verified: false }, rating: 0, reviewsCount: 0,
    categories: [{ slug: "servicios-belleza", nombre: "Belleza y Cuidado Personal" }] as never,
  }));
  const clases = (elemento: RegExp) => /class="([^"]*)"/.exec(elemento.exec(html)?.[0] ?? "")?.[1]?.split(" ") ?? [];
  assert.ok(clases(/<button[^>]*Agregar a favoritos[^>]*>/).includes("z-10"));
  assert.ok(!clases(/<div class="absolute top-0 left-3\.5[^>]*>/).some((clase) => clase.startsWith("z-")));
  assert.ok(clases(/<a [^>]*>/).includes("isolate"), "sin esto, el corazón pasaría por encima de una barra fija al desplazarse");
});
