/**
 * Lo que se cree de quien vende antes de escribirle.
 *
 * Quien no tenía reseñas salía con cinco estrellas oscuras junto a «0 ventas», y la mitad de una calificación de 3
 * también: las vacías iban del color del borde, casi negro. Y en el teléfono, la flecha de regresar tapaba «Negociable».
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buscarElementos, cargarReal } from "../../lib/pruebas/cargar-real";
import { textoDe } from "../../lib/pruebas/pintar-cliente";
import { RatingStars } from "../shared/rating-stars";
import { SellerCardMini } from "./seller-card-mini";

const tarjeta = (cuenta: object) =>
  renderToStaticMarkup(createElement(SellerCardMini, { seller: { id: "v1", nombre: "Ana", foto: null, trust_level: "nuevo", ...cuenta } as never }));
const estrellas = (html: string) => html.match(/lucide-star/g)?.length ?? 0;
const texto = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

test("en la ficha, quien no tiene reseñas lo dice con palabras y sin una sola estrella", () => {
  for (const average_rating of [0, null]) {
    const html = tarjeta({ average_rating, reviews_count: 0, total_sales: 0 });
    assert.equal(estrellas(html), 0);
    assert.match(texto(html), /Sin reseñas · 0 ventas/);
  }
});

test("con reseñas enseña la calificación, cuántas son y cuánto ha vendido", () => {
  const html = tarjeta({ average_rating: 4.5, reviews_count: 2, total_sales: 1 });
  assert.equal(estrellas(html), 5);
  assert.match(texto(html), /4\.5 \(2\) 1 venta /);
  assert.doesNotMatch(texto(html), /Sin reseñas/);
});

test("una estrella vacía se ve tenue, y no del color del borde ni del de las llenas", () => {
  const html = renderToStaticMarkup(createElement(RatingStars, { rating: 3 }));
  const clases = [...html.matchAll(/<svg[^>]*class="([^"]*)"/g)].map(([, clase]) => clase!);
  const vacias = clases.filter((clase) => !clase.includes("text-gold"));
  assert.deepEqual([clases.length, vacias.length], [5, 2]);
  for (const clase of vacias) {
    assert.match(clase, /\bopacity-20\b/);
    assert.doesNotMatch(clase, /--border/);
  }
});

test("en el teléfono, «Negociable» se lee junto al precio y solo si lo es", async () => {
  const { ProductDetailMobile } = await cargarReal<{ ProductDetailMobile: (props: object) => unknown }>("components/product/product-detail-mobile.tsx", {
    stubs: {
      "next/navigation": { usePathname: () => "/hogar/mesa", useRouter: () => ({}), useSearchParams: () => new URLSearchParams() },
      "@/lib/chat/entrada-chat": { enlaceAlChat: () => ({}), textoDeCompra: () => "" },
    },
    aislarEntrada: { reales: [] },
  });
  const cuantas = (precio_negociable: boolean) =>
    buscarElementos(ProductDetailMobile({ product: { id: "p1", titulo: "Mesa", estatus: "disponible", precio: 900, precio_negociable }, seller: { id: "v1" }, user: null }), "span")
      .filter((nodo) => textoDe(nodo) === "Negociable").length;
  assert.deepEqual([cuantas(true), cuantas(false)], [1, 0]);
});
