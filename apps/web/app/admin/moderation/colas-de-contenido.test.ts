/**
 * Las colas de contenido le dicen a cada fila si eso se reporto por
 * seguridad infantil, en ese reporte o en otro sobre lo mismo, abierto o
 * cerrado. Con eso la fila no le ofrece a un moderador restaurar algo que la
 * base solo deja a un admin.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buscarElementos, cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { textoDe } from "../../../lib/pruebas/pintar-cliente";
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
  communities: "communities",
  requests: "purchase_requests",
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
async function marcas(cola: string, tabla: string, servidor: Record<string, Fila[]>, errores: Record<string, { status: number; body: unknown }> = {}) {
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
          createAdminClient: () => crearSupabaseFalso({ usuario: null, tablas: servidor, errores }).cliente,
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

  test(`${cola}: si no se pudo comprobar, la fila lo sabe`, async () => {
    const fallo = { reports: { status: 500, body: { code: "XX000", message: "fallo sintetico" } } };
    assert.deepEqual(await marcas(cola, tabla, { community_events: [] }, fallo), ["sin_comprobar", "sin_comprobar", "sin_comprobar"]);
  });
}

/** Lo que la fila de una cola recibe de lo reportado. */
async function filas(cola: string, tabla: string, contenido: Fila) {
  const sesion = crearSupabaseFalso({
    usuario: { id: MODERADOR }, tablas: { user_roles: [{ role: "moderator" }], reports: [reporte(1, UNO)], profiles: [] },
  });
  const servidor = crearSupabaseFalso({ usuario: null, tablas: { reports: [], community_events: [], [tabla]: [{ id: UNO, ...contenido }] } });
  const ReportRowActions = () => null;
  const { default: Pagina } = await cargarReal<{ default: () => Promise<ReactElement> }>(`app/admin/moderation/${cola}/page.tsx`, {
    aislarEntrada: {
      reales: ["@vicino/shared", "@/lib/auth/require-admin-or-moderator-page", "@/lib/auth/destino-seguro", "@/lib/admin/reporteros", "@/lib/admin/seguridad-infantil"],
    },
    stubs: {
      "@sentry/nextjs": sentryEspia(),
      "@/lib/supabase/server": { createClient: async () => sesion.cliente },
      "@/lib/supabase/admin": { createAdminClient: () => servidor.cliente },
      "../report-row-actions": { ReportRowActions },
      "@/lib/comunidades/media": { firmarImagenesComunidad: async () => new Map() },
      "@/lib/comunidades/group-photo": { COMMUNITY_PHOTO_BUCKET: "", readCommunityPhotoPath: () => null },
    },
  });
  const arbol = await Pagina();
  return {
    texto: textoDe(arbol),
    oculto: buscarElementos(arbol, ReportRowActions)[0]?.props?.targetHidden,
    fotos: buscarElementos(arbol, "img").map((foto) => foto.props?.src),
    enlaces: buscarElementos(arbol, "a").map((enlace) => enlace.props?.href),
  };
}

const ANA = { nombre: "Ana Ruiz", es_vendedor: false, seller_type: null, nombre_negocio: null };

test("una comunidad reportada enseña su nombre, su propósito y quién la administra, y si ya está oculta", async () => {
  const comunidad = {
    nombre: "Corredores de Cholula", descripcion: "Salimos los domingos", foto_path: null, es_privada: true,
    is_hidden: false, archived_at: null, miembros_count: 12, administra: ANA,
  };
  const { texto, oculto } = await filas("communities", "communities", comunidad);
  for (const dice of ["Corredores de Cholula", "Salimos los domingos", "Ana Ruiz", "12 personas", "Privada", "Visible"]) {
    assert.ok(texto.includes(dice), `falta «${dice}» en ${texto}`);
  }
  assert.equal(oculto, false);
  assert.equal((await filas("communities", "communities", { ...comunidad, is_hidden: true })).oculto, true);
});

test("una solicitud reportada enseña lo que pide y de quién es; cerrada o vencida, ya no hay qué cerrar", async () => {
  const solicitud = { title: "Busco una silla", description: "De madera", image_url: null, status: "open", expires_at: "2099-01-01T00:00:00Z", pide: ANA };
  const { texto, oculto } = await filas("requests", "purchase_requests", solicitud);
  for (const dice of ["Busco una silla", "De madera", "Ana Ruiz", "Abierta"]) assert.ok(texto.includes(dice), `falta «${dice}» en ${texto}`);
  assert.equal(oculto, false);
  for (const status of ["closed", "expired"]) {
    assert.equal((await filas("requests", "purchase_requests", { ...solicitud, status })).oculto, true, status);
  }
});

test("la foto de una solicitud reportada se ve siempre, y se abre aparte solo si su dirección puede ser la de una foto", async () => {
  const con = async (image_url: string) => {
    const { fotos, enlaces } = await filas("requests", "purchase_requests", { title: "Busco una silla", description: null, image_url, status: "open", expires_at: "2099-01-01T00:00:00Z", pide: ANA });
    assert.deepEqual(fotos, [image_url]);
    return enlaces;
  };
  assert.deepEqual(await con("https://fotos.invalid/silla.jpg"), ["https://fotos.invalid/silla.jpg"]);
  assert.deepEqual(await con("https://fotos.invalid/_interno"), [undefined]);
});

test("una reseña reportada enseña sus fotos, y las de seguridad infantil solo a un admin", async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase-falso.invalid";
  const FOTO = "https://supabase-falso.invalid/storage/v1/object/public/review-media/u1/v1/1-0.jpg";
  const resena = { id: UNO, rating: 1, comentario: "Mal", fotos: [FOTO], is_hidden: false, visible: true, created_at: null, reviewer: null, reviewed: null };
  const abrir = async (role: string, infantil: boolean | "sin_comprobar") => {
    const sesion = crearSupabaseFalso({
      usuario: { id: MODERADOR }, tablas: { user_roles: [{ role }], reports: [reporte(1, UNO)], profiles: [], reviews: [resena] },
    });
    const servidor = { reports: infantil === true ? [{ target_id: UNO }] : [], community_events: [] };
    const errores: Record<string, { status: number; body: unknown }> = infantil === "sin_comprobar" ? { reports: { status: 500, body: { code: "XX000", message: "fallo sintetico" } } } : {};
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
        "@/lib/supabase/admin": { createAdminClient: () => crearSupabaseFalso({ usuario: null, tablas: servidor, errores }).cliente },
      },
    });
    const pedidas = () => new URL(sesion.peticiones.find(({ recurso }) => recurso === "reviews")!.url).searchParams.get("select") ?? "";
    const html = renderToStaticMarkup(await Pagina());
    assert.match(pedidas(), /(^|,)fotos(,|$)/);
    if (infantil === "sin_comprobar") assert.match(html, /Trae fotos que no se muestran aquí: no se pudo comprobar/);
    return { foto: html.includes(`src="${FOTO}"`), aviso: /Trae fotos que no se muestran aquí/.test(html) };
  };
  assert.deepEqual(await abrir("moderator", "sin_comprobar"), { foto: false, aviso: true });
  assert.deepEqual(await abrir("moderator", false), { foto: true, aviso: false });
  assert.deepEqual(await abrir("moderator", true), { foto: false, aviso: true });
  assert.deepEqual(await abrir("admin", true), { foto: true, aviso: false });
});

test("la publicacion del hilo de un evento lleva la marca de su evento", async () => {
  const servidor = { community_events: [{ id: PAREJA, post_id: UNO }], reports: [{ target_id: PAREJA }] };
  assert.deepEqual(await marcas("community-posts", "community_posts", servidor), [true, true, false]);
});
