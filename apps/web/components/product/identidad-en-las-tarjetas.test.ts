/**
 * Cada tarjeta dice si la cuenta que publica tiene la identidad aprobada, y a su lado el nivel que ganó.
 *
 * Las tarjetas importan acciones de servidor, que cargan "server-only": ese paquete no existe
 * fuera de Next y el primer import lo resuelve a un módulo vacío. Va antes que ellas.
 */
import "../../lib/vidrio/pruebas/sin-server-only.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ProductCarousel } from "@/components/home/product-carousel";
import { StorePost } from "@/components/home/store-post";
import { ProductCard } from "@/components/product/product-card";
import { SellerCardMini } from "@/components/product/seller-card-mini";
import { LocationBar } from "@/components/shared/location-bar";
import { buscarElementos, cargarReal } from "@/lib/pruebas/cargar-real";

const ID = "11111111-1111-4111-8111-111111111111";
const SELLO = /aria-label="(?:Vendedor v|V)erificado"/;
const RAYO = /lucide-zap/;

type Cuenta = { is_verified: boolean | null | undefined; trust_level: string };

const publicacion = { id: ID, titulo: "Pan", precio: 20, modo_precio: "precio", imagen_principal: null, categoria: "comida", slug: "pan", product_categories: [] };
const perfil = (cuenta: Cuenta) => ({ nombre: "Ana", average_rating: 0, reviews_count: 0, ...cuenta });

const TARJETAS: Record<string, (cuenta: Cuenta) => ReactElement> = {
  "la tarjeta de publicación": ({ is_verified, trust_level }) => createElement(ProductCard, {
    id: ID, titulo: "Pan", precio: 20, imagen: null, categoria: "comida", slug: "pan", rating: 0, reviewsCount: 0,
    vendedor: { nombre: "Ana", trust_level: trust_level as "nuevo", is_verified },
  }),
  "las filas de Inicio": (cuenta) => createElement(ProductCarousel, { fila: "recientes", products: [{ ...publicacion, profiles: perfil(cuenta) }] }),
  "«Cerca de ti»": ({ is_verified, trust_level }) => createElement(LocationBar, {
    managed: true, hayUbicacionEnServidor: true,
    productosIniciales: [{
      ...publicacion, tipo_entrega: "acordar", distance_meters: 300, vendedor_nombre: "Ana", vendedor_trust: trust_level,
      vendedor_verificado: is_verified === true, vendedor_rating: 0, vendedor_reviews: 0,
    }],
  }),
  "«Siguiendo»": ({ is_verified, trust_level }) => createElement(StorePost, {
    id: ID, href: "/comida/pan", storeId: "v1", store: "Ana", letter: "A", tier: trust_level as "nuevo", verificada: is_verified === true,
    cat: "Comida", when: "hoy", title: "Pan", price: 20, rating: 0, count: 0, imgLabel: "Pan",
  }),
  "quien vende, en la ficha": (cuenta) => createElement(SellerCardMini, {
    seller: { id: "v1", foto: null, metodos_pago_aceptados: null, total_sales: 0, ...perfil(cuenta) } as never,
  }),
};

for (const [donde, tarjeta] of Object.entries(TARJETAS)) {
  const html = (cuenta: Cuenta) => renderToStaticMarkup(tarjeta(cuenta));

  test(`${donde}: con la identidad aprobada lleva el sello, aunque no haya vendido`, () => {
    assert.match(html({ is_verified: true, trust_level: "nuevo" }), SELLO);
    assert.match(html({ is_verified: true, trust_level: "nuevo" }), /#7A4FCC/i);
    // El valor que se guarda al aprobar la identidad no enseña «Activo»: eso se gana.
    const reciente = html({ is_verified: true, trust_level: "verificado" });
    assert.match(reciente, SELLO);
    assert.doesNotMatch(reciente, RAYO);
  });

  test(`${donde}: sin identidad aprobada no hay sello, por más nivel que tenga`, () => {
    for (const trust_level of ["nuevo", "verificado", "confiable", "estrella", "elite"]) {
      for (const is_verified of [false, null, undefined]) {
        assert.doesNotMatch(html({ is_verified, trust_level }), /verificado|#7A4FCC/i, `${trust_level} con ${is_verified}`);
      }
    }
    assert.match(html({ is_verified: false, trust_level: "verificado" }), RAYO);
  });
}

test("«Más productos» también lo dice", async () => {
  const Tarjeta = () => null;
  const { MasProductos } = await cargarReal<{ MasProductos: (props: object) => ReactElement }>("components/home/mas-productos.tsx", {
    stubs: {
      react: { useState: (v: unknown) => [typeof v === "function" ? v() : v, () => {}], useEffect: () => {}, useRef: () => ({ current: null }), useCallback: (f: unknown) => f, useMemo: (f: () => unknown) => f() },
      "@/components/product/product-card": { ProductCard: Tarjeta },
      "@/hooks/use-infinite-cursor": {
        useInfiniteCursor: () => ({
          items: [{ ...publicacion, profiles: perfil({ is_verified: true, trust_level: "nuevo" }) }, { ...publicacion, id: "p2", profiles: [perfil({ is_verified: false, trust_level: "nuevo" })] }],
          hasMore: false, isLoading: false, error: null, loadMore: () => {}, retry: () => {}, sentinelRef: null,
        }),
      },
    },
    aislarEntrada: { reales: ["@vicino/shared"] },
  });
  const tarjetas = buscarElementos(MasProductos({ initialCursor: "2026-12-01T00:00:00Z|x", lat: null, lng: null }), Tarjeta);
  assert.deepEqual(tarjetas.map(({ props }) => (props?.vendedor as { is_verified?: boolean }).is_verified), [true, false]);
});
