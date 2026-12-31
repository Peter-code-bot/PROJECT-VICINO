/** «Cerrar solicitud» solo le sale a su dueño, y solo mientras sigue abierta. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal, buscarElementos, buscarPorProp, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { textoDe } from "../../../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso, type Fila } from "../../../lib/pruebas/supabase-falso";
import { visitaQueCabe } from "../../../lib/pruebas/visita-que-cabe";

type Pagina = { default: (props: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, never>> }) => Promise<unknown> };

const ID = "30000000-0000-4000-8000-000000000020";
const DUENA = "30000000-0000-4000-8000-000000000001";
const OTRA = "30000000-0000-4000-8000-000000000002";
const ABIERTA: Fila = {
  id: ID, buyer_id: DUENA, title: "Busco una silla", description: null, budget_estimated: null, image_url: null,
  status: "open", expires_at: "2099-01-01T00:00:00Z", created_at: "2026-12-20T18:00:00Z",
  profiles: { nombre: "Ana", avatar_url: null, es_vendedor: false, seller_type: null, nombre_negocio: null },
};

async function abrir(quien: string | null, solicitud: Fila = {}) {
  const { cliente } = crearSupabaseFalso({
    usuario: quien ? { id: quien } : null,
    tablas: { purchase_requests: [{ ...ABIERTA, ...solicitud }], purchase_request_categories: [], request_responses: [] },
    rpc: { contar_ofertas: () => ({ status: 200, body: 0 }) },
  });
  const CerrarSolicitud = () => null;
  const { default: Solicitud } = await cargarReal<Pagina>("app/(marketplace)/solicitudes/[id]/page.tsx", {
    stubs: {
      ...visitaQueCabe,
      "@sentry/nextjs": sentryEspia(),
      "@/lib/supabase/server": { createClient: async () => cliente },
      "next/navigation": { notFound: () => { throw new Error("notFound"); } },
      "@/components/solicitudes/cerrar-solicitud": { CerrarSolicitud },
    },
    aislarEntrada: { reales: ["react", "@vicino/shared", "@/lib/catalogo/estado-consulta", "@/lib/solicitudes/mis-solicitudes", "@/lib/solicitudes/request-navigation", "@/lib/perfil/inicial-de-nombre"] },
  });
  const arbol = await Solicitud({ params: Promise.resolve({ id: ID }), searchParams: Promise.resolve({}) });
  return { boton: buscarElementos(arbol, CerrarSolicitud).map(({ props }) => props), texto: textoDe(arbol), titulo: buscarPorProp(arbol, "id", "ofertas-titulo") };
}

test("a su dueño, abierta, le sale para cerrar esa solicitud", async () => {
  assert.deepEqual((await abrir(DUENA)).boton, [{ requestId: ID }]);
});

test("el título de las ofertas recibe el foco cuando «Cerrar solicitud» se va", async () => {
  const { titulo } = await abrir(DUENA);
  assert.deepEqual(titulo.map((props) => [props.tabIndex, textoDe(props.children)]), [[-1, "Ofertas (0)"]]);
});

for (const [caso, quien] of [["a otra persona", OTRA], ["sin sesión", null]] as const) {
  test(`${caso} no le sale`, async () => {
    const { boton, texto } = await abrir(quien);
    assert.match(texto, /Busco una silla/);
    assert.deepEqual(boton, []);
  });
}

for (const [caso, solicitud, etiqueta] of [
  ["cerrada", { status: "closed" }, "Cerrada"],
  // Las mismas palabras que en «Mis solicitudes», y también con la fecha de Puebla.
  ["vencida", { status: "expired", expires_at: "2025-03-05T04:00:00Z" }, "Venció el 4 de marzo de 2025"],
  ["pasada de fecha, aunque la base aún no la marque", { expires_at: "2020-01-01T00:00:00Z" }, "Venció el 31 de diciembre de 2019"],
] as const) {
  test(`${caso} no le sale ni a su dueño`, async () => {
    const { boton, texto } = await abrir(DUENA, solicitud);
    assert.ok(texto.includes(etiqueta), texto);
    assert.deepEqual(boton, []);
  });
}
