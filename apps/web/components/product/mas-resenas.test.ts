/**
 * «Ver más reseñas» desde una ficha abierta antes de que VICINO se actualizara: la acción ya
 * no existe, así que repetir falla siempre. El aviso decía «Inténtalo de nuevo».
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../lib/pruebas/pintar-cliente";

const BotonActualizar = () => null;

async function verMas(falla: Error) {
  const pintor = pintorDeCliente();
  const { ProductReviewsDrawer } = await cargarReal<{ ProductReviewsDrawer: (props: object) => { type: (props: object) => unknown } }>("components/product/product-reviews-drawer.tsx", {
    stubs: {
      react: { ...pintor.react, useId: () => "id" },
      "@/app/(marketplace)/reviews/actions": { loadSellerReviews: async () => { throw falla; } },
      "@/components/shared/boton-actualizar": { BotonActualizar },
    },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/sin-lanzar", "@/lib/accion-de-otra-version", "@/lib/next-navigation-error", "@/lib/perfil/inicial-de-nombre", "@/lib/cortar-texto"] },
  });
  const props = {
    open: true, onClose: () => {}, reviews: [], averageRating: 5, reviewsCount: 3, sellerId: "v1", sellerName: "Local de prueba",
    sellerAvatar: null, currentUserId: null, currentProductId: "p1",
  };
  const cajon = pintor.montar(ProductReviewsDrawer(props).type, props);
  await cajon.tocar(cajon.botones().find((nombre) => /más reseñas/.test(nombre)) ?? "Ver más reseñas");
  return { texto: textoDe(cajon.arbol()), actualizar: buscarElementos(cajon.arbol(), BotonActualizar) };
}

test("con una versión anterior no pide repetir: ofrece actualizar", async () => {
  const { texto, actualizar } = await verMas(Object.assign(new Error("Server Action was not found on the server."), { name: "UnrecognizedActionError" }));
  assert.match(texto, /VICINO se actualizó/);
  assert.match(String(actualizar[0]?.props?.mensaje), /VICINO se actualizó/);
});

test("sin red sí se puede repetir", async () => {
  const { texto } = await verMas(new TypeError("Failed to fetch"));
  assert.match(texto, /No se pudieron cargar más reseñas\. Inténtalo de nuevo\./);
});
