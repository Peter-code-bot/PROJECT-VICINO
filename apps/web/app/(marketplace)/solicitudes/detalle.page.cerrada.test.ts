/** Una solicitud que ya no está abierta: su dueño puede volver a pedirla y quien ofertó lee qué pasó. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { textoDe } from "../../../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso, type Fila } from "../../../lib/pruebas/supabase-falso";
import { visitaQueCabe } from "../../../lib/pruebas/visita-que-cabe";

type Pagina = { default: (props: { params: Promise<{ id: string }>; searchParams: Promise<{ returnTo?: string }> }) => Promise<unknown> };

const ID = "30000000-0000-4000-8000-000000000020";
const DUENA = "30000000-0000-4000-8000-000000000001";
const OFERTO = "30000000-0000-4000-8000-000000000002";
const OTRA = "30000000-0000-4000-8000-000000000003";
const SOLICITUD: Fila = {
  id: ID, buyer_id: DUENA, title: "Busco una silla", description: "De madera", budget_estimated: 300, image_url: null,
  status: "open", expires_at: "2099-01-01T00:00:00Z", created_at: "2026-12-20T18:00:00Z",
  profiles: { nombre: "Ana", avatar_url: null, es_vendedor: false, seller_type: null, nombre_negocio: null },
};
const OFERTA: Fila = {
  id: "o1", seller_id: OFERTO, message_offer: "Tengo una", price_offer: null, linked_product_id: null, created_at: "2026-12-21T18:00:00Z", updated_at: null,
  profiles: { nombre: "Luis", avatar_url: null, es_vendedor: true, seller_type: null, nombre_negocio: null },
};

async function abrir(quien: string, solicitud: Fila = {}, returnTo?: string) {
  const { cliente } = crearSupabaseFalso({
    usuario: { id: quien },
    tablas: {
      purchase_requests: [{ ...SOLICITUD, ...solicitud }],
      purchase_request_categories: [{ categories: { slug: "hogar", nombre: "Hogar" } }],
      request_responses: quien === OFERTO ? [OFERTA] : [],
    },
    rpc: { contar_ofertas: () => ({ status: 200, body: 1 }) },
  });
  const [CerrarSolicitud, VolverAPedir, OffersList] = [() => null, () => null, () => null];
  const { default: Solicitud } = await cargarReal<Pagina>("app/(marketplace)/solicitudes/[id]/page.tsx", {
    stubs: {
      ...visitaQueCabe,
      "@sentry/nextjs": sentryEspia(),
      "@/lib/supabase/server": { createClient: async () => cliente },
      "next/navigation": { notFound: () => { throw new Error("notFound"); } },
      "@/components/solicitudes/cerrar-solicitud": { CerrarSolicitud },
      "@/components/solicitudes/offers-list": { OffersList },
      "@/components/solicitudes/volver-a-pedir": { VolverAPedir },
    },
    aislarEntrada: { reales: ["react", "@vicino/shared", "@/lib/catalogo/estado-consulta", "@/lib/solicitudes/mis-solicitudes", "@/lib/solicitudes/request-navigation", "@/lib/perfil/inicial-de-nombre"] },
  });
  const arbol = await Solicitud({ params: Promise.resolve({ id: ID }), searchParams: Promise.resolve({ returnTo }) });
  return {
    texto: textoDe(arbol),
    cerrar: buscarElementos(arbol, CerrarSolicitud).length,
    volverAPedir: buscarElementos(arbol, VolverAPedir).map(({ props }) => props),
    ofertas: buscarElementos(arbol, OffersList)[0]?.props,
  };
}

const CERRADA = { status: "closed" };
const VENCIDA = { status: "expired", expires_at: "2026-12-22T18:00:00Z" };
const PASADA = { expires_at: "2026-12-22T18:00:00Z" };

for (const [caso, solicitud] of [["cerrada", CERRADA], ["vencida", VENCIDA], ["pasada de fecha, aunque la base aún no la marque", PASADA]] as const) {
  test(`${caso}, su dueño puede volver a pedirla con lo que decía`, async () => {
    const { volverAPedir, cerrar, texto } = await abrir(DUENA, solicitud);
    assert.deepEqual(volverAPedir.map((props) => (props?.solicitud as { categories: Array<{ slug: string }> })).map(({ categories, ...lo }) => ({ ...lo, categories: categories.map(({ slug }) => slug) })), [
      { id: ID, title: "Busco una silla", description: "De madera", budget_estimated: 300, categories: ["hogar"] },
    ]);
    assert.equal(volverAPedir[0]?.userId, DUENA, "al publicarla se abre su lista");
    assert.equal(cerrar, 0);
    assert.doesNotMatch(texto, /Esta solicitud ya/, "a su dueño le basta la etiqueta");
  });
}

test("mientras sigue abierta no se puede volver a pedir ni dice que cerró", async () => {
  assert.deepEqual((await abrir(DUENA)).volverAPedir, []);
  assert.doesNotMatch((await abrir(OFERTO)).texto, /Esta solicitud ya/);
});

for (const [caso, solicitud, linea] of [
  ["cerrada", CERRADA, "Esta solicitud ya se cerró. Ya no puedes cambiar tu oferta."],
  ["vencida", VENCIDA, "Esta solicitud ya venció. Ya no puedes cambiar tu oferta."],
  ["pasada de fecha", PASADA, "Esta solicitud ya venció. Ya no puedes cambiar tu oferta."],
] as const) {
  test(`${caso}, quien ofertó lee qué pasó y sigue viendo su oferta`, async () => {
    const { texto, volverAPedir, ofertas } = await abrir(OFERTO, solicitud);
    assert.ok(texto.includes(linea), texto);
    assert.deepEqual(volverAPedir, [], "no es suya");
    assert.deepEqual([(ofertas?.responses as Fila[]).map(({ id }) => id), ofertas?.isOpen, ofertas?.userHasOffer], [["o1"], false, true]);
  });
}

test("pasada de fecha, quien no ofertó lee que venció y no se le habla de una oferta suya", async () => {
  const { texto } = await abrir(OTRA, PASADA);
  assert.match(texto, /Esta solicitud ya venció\./);
  assert.doesNotMatch(texto, /Ya no puedes cambiar tu oferta/);
});

test("si quita su oferta, vuelve a la lista de donde venía", async () => {
  assert.equal((await abrir(OFERTO, CERRADA, "/?feed=solicitudes&cats=hogar")).ofertas?.volverA, "/?feed=solicitudes&cats=hogar");
  assert.equal((await abrir(OFERTO, CERRADA)).ofertas?.volverA, "/?feed=solicitudes");
});
