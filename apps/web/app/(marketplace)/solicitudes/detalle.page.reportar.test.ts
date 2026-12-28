/** Reportar una solicitud: le sale a quien entró con su cuenta y no es su dueño. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal, buscarPorProp, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso } from "../../../lib/pruebas/supabase-falso";
import { visitaQueCabe } from "../../../lib/pruebas/visita-que-cabe";

type Pagina = { default: (props: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, never>> }) => Promise<unknown> };

const ID = "30000000-0000-4000-8000-000000000020";
const DUENA = "30000000-0000-4000-8000-000000000001";
const OTRA = "30000000-0000-4000-8000-000000000002";

async function reportar(quien: string | null, status = "open") {
  const { cliente } = crearSupabaseFalso({
    usuario: quien ? { id: quien } : null,
    tablas: {
      purchase_requests: [{
        id: ID, buyer_id: DUENA, title: "Busco una silla", description: null, budget_estimated: null, image_url: null,
        status, expires_at: "2099-01-01T00:00:00Z", created_at: "2026-12-20T18:00:00Z",
        profiles: { nombre: "Ana", avatar_url: null, es_vendedor: false, seller_type: null, nombre_negocio: null },
      }],
      purchase_request_categories: [], request_responses: [],
    },
    rpc: { contar_ofertas: () => ({ status: 200, body: 0 }) },
  });
  const { default: Solicitud } = await cargarReal<Pagina>("app/(marketplace)/solicitudes/[id]/page.tsx", {
    stubs: {
      ...visitaQueCabe,
      "@sentry/nextjs": sentryEspia(),
      "@/lib/supabase/server": { createClient: async () => cliente },
      "next/navigation": { notFound: () => { throw new Error("notFound"); } },
    },
    aislarEntrada: { reales: ["react", "@vicino/shared", "@/lib/catalogo/estado-consulta", "@/lib/solicitudes/mis-solicitudes", "@/lib/solicitudes/request-navigation", "@/lib/perfil/inicial-de-nombre"] },
  });
  const arbol = await Solicitud({ params: Promise.resolve({ id: ID }), searchParams: Promise.resolve({}) });
  return buscarPorProp(arbol, "targetType", "purchase_request").map(({ targetId, targetLabel, ariaLabel }) => ({ targetId, targetLabel, ariaLabel }));
}

test("a otra persona con cuenta le sale, abierta o cerrada", async () => {
  const boton = [{ targetId: ID, targetLabel: "Busco una silla", ariaLabel: "Reportar solicitud" }];
  assert.deepEqual(await reportar(OTRA), boton);
  assert.deepEqual(await reportar(OTRA, "closed"), boton);
});

test("ni a su dueño ni a quien no ha entrado", async () => {
  assert.deepEqual(await reportar(DUENA), []);
  assert.deepEqual(await reportar(null), []);
});
