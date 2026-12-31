/**
 * Una solicitud con la oferta de una cuenta que ya no se puede ver. La base entrega esa
 * oferta con `profiles: null`, la lista leía su foto y la página entera dejaba de abrir.
 *
 * Y lo que se lee de las ofertas según quién la abre: quien no la publicó sabe cuántas hay
 * y quién las ve, no lo que dicen.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal } from "../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type Fila } from "../../lib/pruebas/supabase-falso";
import { visitaQueCabe } from "../../lib/pruebas/visita-que-cabe";

const perfil = (nombre: string): Fila => ({
  nombre, avatar_url: null, average_rating: null, reviews_count: null, es_vendedor: false, seller_type: null, nombre_negocio: null,
});
const oferta = (seller_id: string, message_offer: string, profiles: Fila | null): Fila => ({
  id: `de-${seller_id}`, seller_id, message_offer, price_offer: 50, linked_product_id: null, created_at: null, profiles,
});

/** La página real de la solicitud de Ana, como la recibe `usuario`. */
async function abrir(usuario: string, ofertas: Fila[], total = 1): Promise<string> {
  const { cliente } = crearSupabaseFalso({
    usuario: { id: usuario },
    tablas: {
      purchase_requests: [{
        id: "s1", buyer_id: "ana", title: "Busco una bici", description: "Rodada 26", budget_estimated: null, image_url: null,
        status: "open", expires_at: "2999-01-01T00:00:00Z", created_at: "2026-12-22T00:00:00Z", profiles: perfil("Ana"),
      }],
      request_responses: ofertas,
    },
    rpc: { contar_ofertas: () => ({ status: 200, body: total }) },
  });
  const { default: Pagina } = await cargarReal<{ default: (props: object) => Promise<ReactElement> }>("app/(marketplace)/solicitudes/[id]/page.tsx", {
    stubs: {
      ...visitaQueCabe,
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

const QUIEN_LAS_VE = /Cada oferta solo la ven quien la hizo y quien publicó la solicitud\./;

test("a quien no la publicó le dice cuántas hay y quién las ve, y puede hacer la suya", async () => {
  const pagina = await abrir("sofia", [], 3);
  assert.match(pagina, /Ofertas \(3\)/);
  assert.match(pagina, QUIEN_LAS_VE);
  assert.match(pagina, /Agregar mi Oferta/);
  assert.doesNotMatch(pagina, /Aún no hay ofertas/);
});

test("sin ofertas lo dice, e invita a ser el primero a quien puede ofertar", async () => {
  assert.match(await abrir("sofia", [], 0), /Aún no hay ofertas\. ¡Sé el primero!/);
  const deAna = await abrir("ana", [], 0);
  assert.match(deAna, /Aún no hay ofertas\./);
  assert.doesNotMatch(deAna, /Sé el primero/, "nadie se hace una oferta a sí mismo");
  assert.doesNotMatch(deAna, QUIEN_LAS_VE);
});
