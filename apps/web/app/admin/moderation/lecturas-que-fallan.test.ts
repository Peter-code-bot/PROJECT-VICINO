/**
 * Una lectura que fallo no es una cola vacia ni un contenido borrado. Las
 * paginas de moderacion lo dicen, lo mandan a Sentry y no ofrecen botones sobre
 * algo que no pudieron leer.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type Fila, type RespuestaFalsa } from "../../../lib/pruebas/supabase-falso";

const QUIEN_MODERA = "00000000-0000-4000-8000-000000000001";
const REPORTADO = "00000000-0000-4000-8000-00000000000a";
const COMUNIDAD = "00000000-0000-4000-8000-00000000000c";
const FOTO = `${COMUNIDAD}/00000000-0000-4000-8000-000000000002/foto.webp`;
const FALLO: RespuestaFalsa = { status: 500, body: { code: "XX000", message: "fallo sintetico" } };

/** Cada cola con la tabla de su contenido y lo que dice cuando ya no existe. */
const COLAS = [
  { cola: "listings", tabla: "products_services", yaNoExiste: "Producto no encontrado" },
  { cola: "messages", tabla: "messages", yaNoExiste: "Mensaje no encontrado" },
  { cola: "reviews", tabla: "reviews", yaNoExiste: "Reseña no encontrada" },
  { cola: "users", tabla: "profiles", yaNoExiste: "Usuario no encontrado" },
  { cola: "community-posts", tabla: "community_posts", yaNoExiste: "Publicación no encontrada" },
  { cola: "community-events", tabla: "community_events", yaNoExiste: "Evento no encontrado" },
];

const REPORTE: Fila = {
  id: "00000000-0000-4000-8000-000000000101",
  reason: "spam",
  description: null,
  status: "pending",
  created_at: "2026-12-21T18:00:00Z",
  target_id: REPORTADO,
  reporter_id: null,
};

interface Escena {
  rol?: "admin" | "moderator";
  reportes?: Fila[];
  /** Lo reportado, por tabla. Sin nada, ya no existe. */
  contenido?: Record<string, Fila[]>;
  /** Tablas cuya lectura falla, con la sesion y con el cliente de servidor. */
  fallan?: string[];
  sinFirmas?: boolean;
}

async function abrir(
  pagina: string,
  { rol = "moderator", reportes = [REPORTE], contenido = {}, fallan = [], sinFirmas = false }: Escena = {},
) {
  const base = {
    tablas: { user_roles: [{ role: rol }], reports: reportes, ...contenido },
    errores: Object.fromEntries(fallan.map((tabla) => [tabla, FALLO])),
  };
  const storage = {
    from: () => ({
      createSignedUrls: async (rutas: string[]) =>
        sinFirmas
          ? { data: null, error: new Error("almacen caido") }
          : { data: rutas.map((path) => ({ path, signedUrl: `https://fotos.invalid/${path}` })), error: null },
    }),
  };
  const conFotos = (usuario: { id: string } | null) => ({ ...crearSupabaseFalso({ usuario, ...base }).cliente, storage });
  const sentry = sentryEspia();
  const { default: Pagina } = await cargarReal<{ default: () => Promise<ReactNode> }>(
    `app/admin/moderation/${pagina}`,
    {
      aislarEntrada: {
        reales: [
          "@vicino/shared",
          "@/components/admin/aviso-de-fallo",
          "@/lib/auth/require-admin-page",
          "@/lib/auth/require-admin-or-moderator-page",
          "@/lib/admin/reporteros",
          "@/lib/admin/seguridad-infantil",
          "@/lib/chat/attachments",
          "@/lib/comunidades/media",
          "@/lib/comunidades/eventos/leer-eventos",
          "@/lib/comunidades/eventos/vista-evento",
        ],
      },
      stubs: {
        "@sentry/nextjs": sentry,
        "@/lib/supabase/server": { createClient: async () => conFotos({ id: QUIEN_MODERA }) },
        "@/lib/supabase/admin": { createAdminClient: () => conFotos(null) },
        "../report-row-actions": { ReportRowActions: () => createElement("button", null, "BOTONES") },
        "next/link": {
          default: ({ href, children }: { href: string; children?: ReactNode }) => createElement("a", { href }, children),
        },
      },
    },
  );
  return {
    html: renderToStaticMarkup(await Pagina()),
    avisados: sentry.captureException.llamadas.map(([, contexto]) => (contexto?.tags as { action: string }).action),
  };
}

const cuantas = (html: string, texto: string) => html.split(texto).length - 1;

for (const { cola, tabla, yaNoExiste } of COLAS) {
  const pagina = `${cola}/page.tsx`;

  test(`${cola}: si no se pueden leer los reportes, no dice que no hay`, async () => {
    const { html, avisados } = await abrir(pagina, { fallan: ["reports"] });
    assert.match(html, /No se pudieron cargar los reportes/);
    assert.doesNotMatch(html, /✅|pendientes/);
    assert.deepEqual(avisados, [`reports@${cola.replace("-", "_")}`]);
  });

  test(`${cola}: si no se puede leer lo reportado, no lo da por borrado ni ofrece botones`, async () => {
    const { html, avisados } = await abrir(pagina, { fallan: [tabla] });
    assert.match(html, /No se pudo leer .+\. Recarga la página en un momento\./);
    assert.equal(cuantas(html, yaNoExiste), 0);
    assert.equal(cuantas(html, "BOTONES"), 0);
    assert.ok(avisados.includes(`${tabla}@moderation`), `Sentry recibio: ${avisados.join(", ")}`);
  });

  test(`${cola}: lo que ya no existe si se puede cerrar, y sin reportes lo sigue diciendo`, async () => {
    const borrado = await abrir(pagina);
    assert.equal(cuantas(borrado.html, yaNoExiste), 1);
    assert.equal(cuantas(borrado.html, "BOTONES"), 1);
    const vacia = await abrir(pagina, { reportes: [] });
    assert.match(vacia.html, /✅.*Sin .+ pendientes/);
    assert.deepEqual([borrado.avisados, vacia.avisados], [[], []]);
  });
}

const CON_FOTO: Record<string, Fila> = {
  messages: { texto: "", attachments: [{ path: FOTO, tipo: "image" }], is_hidden: true, created_at: null, autor: null },
  "community-posts": {
    cuerpo: "", imagenes: [FOTO], community_id: COMUNIDAD, parent_post_id: null, is_hidden: true,
    created_at: "2026-12-21T17:00:00Z", autor: null, comunidad: null,
  },
  "community-events": {
    titulo: "Evento de prueba", descripcion: "", foto_path: FOTO, community_id: COMUNIDAD, oculto_por_moderacion: true,
    inicia_at: "2026-12-25T01:30:00Z", termina_at: null, lugar_nombre: "Parque", lugar_direccion: null,
    cancelado_at: null, comunidad: null, creador: null,
  },
};

for (const [cola, fila] of Object.entries(CON_FOTO)) {
  test(`${cola}: si no se pueden firmar las fotos, quien modera sabe que las hay`, async () => {
    const contenido = { [cola.replace("-", "_")]: [{ id: REPORTADO, ...fila }] };
    const rota = await abrir(`${cola}/page.tsx`, { contenido, sinFirmas: true });
    assert.equal(cuantas(rota.html, "Foto no disponible"), 1);
    assert.equal(cuantas(rota.html, "BOTONES"), 1);
    assert.deepEqual(rota.avisados, [`firmar_fotos@${cola.replace("-", "_")}`]);

    const bien = await abrir(`${cola}/page.tsx`, { contenido });
    assert.equal(cuantas(bien.html, `src="https://fotos.invalid/${FOTO}"`), 1);
    assert.equal(cuantas(bien.html, "Foto no disponible"), 0);
    assert.deepEqual(bien.avisados, []);
  });
}

test("reportes criticos: si no se pueden leer, no dice que no hay ni esconde el historial", async () => {
  const { html, avisados } = await abrir("critical/page.tsx", { rol: "admin", fallan: ["critical_reports"] });
  assert.match(html, /No se pudieron cargar los reportes críticos/);
  assert.match(html, /No se pudo cargar el historial de denuncias/);
  assert.doesNotMatch(html, /Sin reportes críticos pendientes/);
  assert.deepEqual(avisados, ["critical_reports@pendientes", "critical_reports@historial"]);

  const vacia = await abrir("critical/page.tsx", { rol: "admin" });
  assert.match(vacia.html, /Sin reportes críticos pendientes/);
  assert.doesNotMatch(vacia.html, /No se pud/);
});

test("indice: si no se pudieron contar, ninguna tarjeta dice «Sin pendientes»", async () => {
  const { html, avisados } = await abrir("page.tsx", { fallan: ["reports"] });
  assert.equal(cuantas(html, "No se pudo contar"), COLAS.length);
  assert.equal(cuantas(html, "Sin pendientes"), 0);
  assert.deepEqual(avisados, ["reports@moderation"]);

  const normal = await abrir("page.tsx", { reportes: [{ target_type: "listing" }] });
  assert.equal(cuantas(normal.html, "1 pendiente"), 1);
  assert.equal(cuantas(normal.html, "Sin pendientes"), COLAS.length - 1);
  assert.deepEqual(normal.avisados, []);
});

test("indice: si no se pudieron contar los criticos, el admin ve que falta revisarlos", async () => {
  const { html, avisados } = await abrir("page.tsx", { rol: "admin", fallan: ["critical_reports"] });
  assert.match(html, /href="\/admin\/moderation\/critical".*No se pudieron contar los reportes críticos/);
  assert.deepEqual(avisados, ["critical_reports@moderation"]);

  const sinCriticos = await abrir("page.tsx", { rol: "admin" });
  assert.equal(cuantas(sinCriticos.html, "/admin/moderation/critical"), 0);
});
