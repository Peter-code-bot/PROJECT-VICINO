/**
 * Una solicitud con la oferta de una cuenta que ya no se puede ver. La base entrega esa
 * oferta con `profiles: null`, la lista leía su foto y la página entera dejaba de abrir.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal } from "../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type Fila } from "../../lib/pruebas/supabase-falso";

const perfil = (nombre: string): Fila => ({
  nombre, avatar_url: null, average_rating: null, reviews_count: null, es_vendedor: false, seller_type: null, nombre_negocio: null,
});
const oferta = (seller_id: string, message_offer: string, profiles: Fila | null): Fila => ({
  id: `de-${seller_id}`, seller_id, message_offer, price_offer: 50, linked_product_id: null, created_at: null, profiles,
});

/** La página real de la solicitud de Ana, como la recibe `usuario`. */
async function abrir(usuario: string, ofertas: Fila[]): Promise<string> {
  const { cliente } = crearSupabaseFalso({
    usuario: { id: usuario },
    tablas: {
      purchase_requests: [{
        id: "s1", buyer_id: "ana", title: "Busco una bici", description: "Rodada 26", budget_estimated: null, image_url: null,
        status: "open", expires_at: "2999-01-01T00:00:00Z", created_at: "2026-12-22T00:00:00Z", profiles: perfil("Ana"),
      }],
      request_responses: ofertas,
    },
  });
  const { default: Pagina } = await cargarReal<{ default: (props: object) => Promise<ReactElement> }>("app/(marketplace)/solicitudes/[id]/page.tsx", {
    stubs: {
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/lib/supabase/client": { createClient: () => cliente },
      "@/components/ui/boton-regresar": { BotonRegresar: () => null },
      "next/navigation": { notFound: () => assert.fail("la solicitud no se encontró"), useRouter: () => ({ refresh: () => {} }) },
    },
  });
  return renderToStaticMarkup(await Pagina({ params: Promise.resolve({ id: "s1" }), searchParams: Promise.resolve({}) }));
}

const OFERTAS = [oferta("luis", "Te la llevo hoy", perfil("Luis")), oferta("oculta", "Escríbeme aparte", null)];

test("la solicitud abre y enseña las demás ofertas aunque una sea de una cuenta que ya no se ve", async () => {
  const pagina = await abrir("ana", OFERTAS);
  assert.match(pagina, /Te la llevo hoy/);
  assert.match(pagina, /Ofertas \(1\)/);
  assert.doesNotMatch(pagina, /Escríbeme aparte/);
});

test("quien ya ofertó ve su oferta y no se le pide otra; a quien no ha ofertado, sí", async () => {
  const deLuis = await abrir("luis", OFERTAS);
  assert.match(deLuis, /Te la llevo hoy/);
  assert.doesNotMatch(deLuis, /Agregar mi Oferta/);
  assert.match(await abrir("sofia", OFERTAS), /Agregar mi Oferta/);
});
