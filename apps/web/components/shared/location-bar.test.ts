/**
 * «Cerca de ti» tiraba el modo de precio al armar sus tarjetas: un servicio por
 * cotización decía «Consultar» en la tarjeta y «Cotización» al abrir la ficha.
 * Aquí se pintan la barra, el carrusel y la tarjeta reales.
 *
 * La tarjeta importa acciones de servidor, que cargan "server-only", y ese paquete no
 * existe fuera de Next. El primer import lo resuelve a un módulo vacío: va antes que la barra.
 */
import "../../lib/vidrio/pruebas/sin-server-only.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LocationBar } from "@/components/shared/location-bar";
import type { NearbyProduct } from "@/lib/geo/consulta-cercanos";
import { priceFallbackLabel } from "@/lib/price-mode";

const SIN_PRECIO: NearbyProduct = {
  id: "11111111-1111-4111-8111-111111111111", titulo: "Instalación de cámaras", slug: "instalacion-de-camaras",
  precio: null, modo_precio: null, imagen_principal: null, categoria: "servicios", tipo_entrega: "acordar", distance_meters: 300,
  vendedor_nombre: "Ana", vendedor_trust: "nuevo", vendedor_rating: 0, vendedor_reviews: 0, product_categories: [],
};

for (const modo of ["cotizacion", "reservacion"]) {
  test(`«Cerca de ti»: una publicación por ${modo} dice lo mismo que su ficha`, () => {
    const html = renderToStaticMarkup(createElement(LocationBar, {
      managed: true, hayUbicacionEnServidor: true, productosIniciales: [{ ...SIN_PRECIO, modo_precio: modo }],
    }));
    assert.ok(html.includes(SIN_PRECIO.titulo), "no se pintó la tarjeta");
    assert.ok(html.includes(`>${priceFallbackLabel(modo)}<`), `la tarjeta no dice «${priceFallbackLabel(modo)}»`);
  });
}

test("«Cerca de ti»: una publicación que se cobra por mes lo dice en su tarjeta", () => {
  const html = renderToStaticMarkup(createElement(LocationBar, {
    managed: true, hayUbicacionEnServidor: true, productosIniciales: [{ ...SIN_PRECIO, precio: 6000, modo_precio: "precio", unidad_precio: "mes" }],
  }));
  assert.match(html, />\$6,000<span[^>]*>\/mes</);
});

test("«Cerca de ti» sin publicaciones dice hasta dónde buscó y deja cambiar la zona o la distancia", () => {
  const html = renderToStaticMarkup(createElement(LocationBar, { managed: true, hayUbicacionEnServidor: true, productosIniciales: [] }));
  assert.match(html, /Sin publicaciones en un radio de 10 km\./);
  assert.match(html, /<button[^>]*aria-haspopup="dialog"[^>]*>Cambiar zona o distancia<\/button>/);
  assert.doesNotMatch(html, /<a /, "el buscador usa la misma zona y tampoco tendría nada");
});
