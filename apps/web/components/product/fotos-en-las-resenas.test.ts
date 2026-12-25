/** Quien reseña puede subir fotos, y en «Reseñas» de la publicación no salían: solo en la tienda. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente } from "../../lib/pruebas/pintar-cliente";

const FotosDeResena = () => null;
const FOTOS = ["https://ejemplo.supabase.co/storage/v1/object/public/review-media/a/1.jpg", null];

const resena = (id: string, extra: object) => ({
  id, rating: 5, comentario: "Muy bien", created_at: "2026-12-24T00:00:00Z", review_type: "buyer_to_seller",
  respuesta: null, respuesta_fecha: null, reviewer_id: "u1", profiles: null, products_services: null, ...extra,
});

async function abrir(reviews: object[], mas: object[] = []) {
  const pintor = pintorDeCliente();
  const { ProductReviewsDrawer } = await cargarReal<{ ProductReviewsDrawer: (props: object) => { type: (props: object) => unknown } }>("components/product/product-reviews-drawer.tsx", {
    stubs: {
      react: { ...pintor.react, useId: () => "id" },
      "@/app/(marketplace)/reviews/actions": {
        loadSellerReviews: async () => ({ success: true, snapshot: { reviews: mas, summary: { count: reviews.length + mas.length, average: 5 }, own_local_review: null } }),
      },
      "@/components/shared/fotos-de-resena": { FotosDeResena },
    },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/sin-lanzar", "@/lib/perfil/inicial-de-nombre", "@/lib/cortar-texto"] },
  });
  const props = {
    open: true, onClose: () => {}, reviews, averageRating: 5, reviewsCount: reviews.length + mas.length, sellerId: "v1",
    sellerName: "Local de prueba", sellerAvatar: null, currentUserId: null, currentProductId: "p1",
  };
  const cajon = pintor.montar(ProductReviewsDrawer(props).type, props);
  return { cajon, fotos: () => buscarElementos(cajon.arbol(), FotosDeResena).map((e) => e.props?.fotos) };
}

test("cada reseña enseña sus fotos", async () => {
  const { fotos } = await abrir([resena("r1", { fotos: FOTOS }), resena("r2", {})]);
  assert.deepEqual(fotos(), [FOTOS, undefined]);
});

test("también las que llegan con «Cargar más reseñas»", async () => {
  const { cajon, fotos } = await abrir([resena("r1", {})], [resena("r2", { fotos: FOTOS })]);
  await cajon.tocar("Cargar más reseñas");
  assert.deepEqual(fotos(), [undefined, FOTOS]);
});
