/**
 * «Reseñas» > Recibidas y Dejadas: cada una lleva el nombre con que se vendió, como en Pendientes,
 * Historial y Ventas, aunque la publicación se llame ahora de otra forma.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente } from "../../../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso, type Fila } from "../../../lib/pruebas/supabase-falso";

const PUBLICACION = { id: "00000000-0000-4000-8000-0000000000c1", titulo: "Pan de prueba", categoria: "comida", slug: "pan-de-prueba", imagen_principal: null, product_categories: [] };
const resena = (venta: Fila | null, publicacion: Fila | null = PUBLICACION): Fila => ({
  id: "r1", rating: 5, comentario: "Muy bien", fotos: null, respuesta: null, respuesta_fecha: null, created_at: "2026-12-20T18:00:00Z",
  profiles: { nombre: "Lupe" }, products_services: publicacion, sale_confirmations: venta,
});
const VENDIDA = { terms_snapshot: { title: "Pan de ayer" } };

/** Las publicaciones que enseña cada pestaña: lo que da la página, pintado con las pestañas de verdad. */
async function publicaciones(fila: Fila) {
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: { id: "10000000-0000-4000-8000-000000000001" },
    tablas: {
      // La base solo devuelve lo que se pide.
      reviews: (url) => {
        const pedidas = url.searchParams.get("select") ?? "";
        return [Object.fromEntries(Object.entries(fila).filter(([columna]) => pedidas.includes(columna)))];
      },
      sale_confirmations: [],
    },
  });
  const Pestanas = () => null;
  const { default: Pagina } = await cargarReal<{ default: () => Promise<unknown> }>("app/seller/reviews/page.tsx", {
    stubs: {
      "@sentry/nextjs": sentryEspia(),
      "@/lib/supabase/server": { createClient: async () => cliente },
      "./review-tabs": { ReviewTabs: Pestanas },
    },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/catalogo/estado-consulta"] },
  });
  const props = buscarElementos(await Pagina(), Pestanas)[0]?.props;
  assert.ok(props, "la página no llegó a pintar las pestañas");

  const ReviewProductLink = () => null;
  const pintor = pintorDeCliente();
  const { ReviewTabs } = await cargarReal<{ ReviewTabs: (props: object) => unknown }>("app/seller/reviews/review-tabs.tsx", {
    stubs: { react: pintor.react, "@/components/shared/review-product-link": { ReviewProductLink } },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/utils", "@/lib/historial/titulo-acordado"] },
  });
  const pantalla = pintor.montar(ReviewTabs, props);
  const enlace = () => buscarElementos(pantalla.arbol(), ReviewProductLink).map(({ props: p }) => p);
  const recibidas = enlace();
  await pantalla.tocar("Dejadas1");
  return { recibidas, dejadas: enlace(), pedidas: peticiones.filter(({ recurso }) => recurso === "reviews").map(({ url }) => new URL(url).searchParams.get("select") ?? "") };
}

test("las recibidas y las dejadas llevan el nombre con que se vendió", async () => {
  const { recibidas, dejadas } = await publicaciones(resena(VENDIDA));
  assert.deepEqual(recibidas.map((p) => (p?.product as Fila).titulo), ["Pan de ayer"]);
  assert.deepEqual(dejadas.map((p) => (p?.product as Fila).titulo), ["Pan de ayer"]);
  // Sigue llevando a la publicación de ahora.
  assert.equal((recibidas[0]?.product as Fila).slug, "pan-de-prueba");
});

test("sin el nombre guardado en la venta, o sin venta, sale el de la publicación", async () => {
  for (const venta of [{ terms_snapshot: null }, { terms_snapshot: { title: " " } }, null]) {
    const { recibidas, dejadas } = await publicaciones(resena(venta));
    assert.deepEqual([...recibidas, ...dejadas].map((p) => (p?.product as Fila).titulo), ["Pan de prueba", "Pan de prueba"]);
  }
});

test("si la publicación ya no se puede ver, dice qué se vendió y no lleva a ningún lado", async () => {
  const { recibidas } = await publicaciones(resena(VENDIDA, null));
  assert.deepEqual([recibidas[0]?.product, recibidas[0]?.titulo], [null, "Pan de ayer"]);
});
