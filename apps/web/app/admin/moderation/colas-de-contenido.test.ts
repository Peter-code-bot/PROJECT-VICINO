/**
 * Las cinco colas de contenido le dicen a cada fila si eso se reporto por
 * seguridad infantil, en ese reporte o en otro sobre lo mismo, abierto o
 * cerrado. Con eso la fila no le ofrece a un moderador restaurar algo que la
 * base solo deja a un admin.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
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

test("una reseña reportada enseña sus fotos, y las de seguridad infantil solo a un admin", async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase-falso.invalid";
  const FOTO = "https://supabase-falso.invalid/storage/v1/object/public/review-media/u1/v1/1-0.jpg";
  const resena = { id: UNO, rating: 1, comentario: "Mal", fotos: [FOTO], is_hidden: false, visible: true, created_at: null, reviewer: null, reviewed: null };
  const abrir = async (role: string, infantil: boolean) => {
    const sesion = crearSupabaseFalso({
      usuario: { id: MODERADOR }, tablas: { user_roles: [{ role }], reports: [reporte(1, UNO)], profiles: [], reviews: [resena] },
    });
    const servidor = { reports: infantil ? [{ target_id: UNO }] : [], community_events: [] };
    const { default: Pagina } = await cargarReal<{ default: () => Promise<ReactElement> }>("app/admin/moderation/reviews/page.tsx", {
      aislarEntrada: {
        reales: [
          "@vicino/shared", "@/lib/auth/require-admin-or-moderator-page", "@/lib/admin/reporteros", "@/lib/admin/seguridad-infantil",
          "@/components/shared/fotos-de-resena",
        ],
      },
      stubs: {
        "@sentry/nextjs": sentryEspia(),
        "@/lib/supabase/server": { createClient: async () => sesion.cliente },
        "@/lib/supabase/admin": { createAdminClient: () => crearSupabaseFalso({ usuario: null, tablas: servidor }).cliente },
      },
    });
    const pedidas = () => new URL(sesion.peticiones.find(({ recurso }) => recurso === "reviews")!.url).searchParams.get("select") ?? "";
    const html = renderToStaticMarkup(await Pagina());
    assert.match(pedidas(), /(^|,)fotos(,|$)/);
    return { foto: html.includes(`src="${FOTO}"`), aviso: /Trae fotos que no se muestran aquí/.test(html) };
  };
  assert.deepEqual(await abrir("moderator", false), { foto: true, aviso: false });
  assert.deepEqual(await abrir("moderator", true), { foto: false, aviso: true });
  assert.deepEqual(await abrir("admin", true), { foto: true, aviso: false });
});

test("la publicacion del hilo de un evento lleva la marca de su evento", async () => {
  const servidor = { community_events: [{ id: PAREJA, post_id: UNO }], reports: [{ target_id: PAREJA }] };
  assert.deepEqual(await marcas("community-posts", "community_posts", servidor), [true, true, false]);
});
