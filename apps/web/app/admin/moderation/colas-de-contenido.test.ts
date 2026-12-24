/**
 * Las cinco colas de contenido le dicen a cada fila si eso se reporto por
 * seguridad infantil, en ese reporte o en otro sobre lo mismo, abierto o
 * cerrado. Con eso la fila no le ofrece a un moderador restaurar algo que la
 * base solo deja a un admin.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { buscarElementos, cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type Fila } from "../../../lib/pruebas/supabase-falso";

const MODERADOR = "00000000-0000-4000-8000-000000000001";
const UNO = "00000000-0000-4000-8000-00000000000a";
const OTRO = "00000000-0000-4000-8000-00000000000b";

const COLAS = {
  listings: "products_services",
  reviews: "reviews",
  messages: "messages",
  "community-posts": "community_posts",
  "community-events": "community_events",
};

const PAREJA = "00000000-0000-4000-8000-00000000000c";

const reporte = (numero: number, target_id: string): Fila => ({
  id: `00000000-0000-4000-8000-00000000010${numero}`,
  reason: "spam",
  description: null,
  status: "pending",
  created_at: "2026-12-21T18:00:00Z",
  target_id,
  reporter_id: null,
});

/** Lo que recibe cada fila de la cola: `servidor` es lo que lee el cliente de servidor. */
async function marcas(cola: string, tabla: string, servidor: Record<string, Fila[]>) {
  const sesion = crearSupabaseFalso({
    usuario: { id: MODERADOR },
    tablas: {
      user_roles: [{ role: "moderator" }],
      reports: [reporte(1, UNO), reporte(2, UNO), reporte(3, OTRO)],
      profiles: [],
      [tabla]: [],
    },
  });
  const ReportRowActions = () => null;
  const { default: Pagina } = await cargarReal<{ default: () => Promise<unknown> }>(
    `app/admin/moderation/${cola}/page.tsx`,
    {
      aislarEntrada: {
        reales: [
          "@vicino/shared",
          "@/lib/auth/require-admin-or-moderator-page",
          "@/lib/admin/publicaciones-conservadas",
          "@/lib/precio/leer-unidades",
          "@/lib/admin/reporteros",
          "@/lib/admin/seguridad-infantil",
        ],
      },
      stubs: {
        "@sentry/nextjs": sentryEspia(),
        "@/lib/supabase/server": { createClient: async () => sesion.cliente },
        "@/lib/supabase/admin": {
          createAdminClient: () => crearSupabaseFalso({ usuario: null, tablas: servidor }).cliente,
        },
        "../report-row-actions": { ReportRowActions },
      },
    },
  );
  return buscarElementos(await Pagina(), ReportRowActions).map(({ props }) => props?.seguridadInfantil);
}

for (const [cola, tabla] of Object.entries(COLAS)) {
  test(`${cola}: marca todo lo reportado por seguridad infantil, y solo eso`, async () => {
    // El de UNO ya esta cerrado: no viene en la cola, solo en la lectura de la marca.
    assert.deepEqual(await marcas(cola, tabla, { community_events: [], reports: [{ target_id: UNO }] }), [true, true, false]);
  });
}

test("la publicacion del hilo de un evento lleva la marca de su evento", async () => {
  const servidor = { community_events: [{ id: PAREJA, post_id: UNO }], reports: [{ target_id: PAREJA }] };
  assert.deepEqual(await marcas("community-posts", "community_posts", servidor), [true, true, false]);
});
