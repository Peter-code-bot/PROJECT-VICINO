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
/** La de una comunidad, en la carpeta de esa comunidad. */
const FOTO_DE_GRUPO = `${REPORTADO}/00000000-0000-4000-8000-000000000002/00000000-0000-4000-8000-000000000003.webp`;
const FALLO: RespuestaFalsa = { status: 500, body: { code: "XX000", message: "fallo sintetico" } };
/** Lo que contesta PostgREST mientras no conoce una tabla. */
const SIN_TABLA: RespuestaFalsa = { status: 404, body: { code: "PGRST205", message: "fallo sintetico" } };

/** Cada cola con la tabla de su contenido y lo que dice cuando ya no existe. */
const COLAS = [
  { cola: "listings", tabla: "products_services", yaNoExiste: "Producto no encontrado" },
  { cola: "messages", tabla: "messages", yaNoExiste: "Mensaje no encontrado" },
  { cola: "reviews", tabla: "reviews", yaNoExiste: "Reseña no encontrada" },
  { cola: "users", tabla: "profiles", yaNoExiste: "Usuario no encontrado" },
  { cola: "community-posts", tabla: "community_posts", yaNoExiste: "Publicación no encontrada" },
  { cola: "community-events", tabla: "community_events", yaNoExiste: "Evento no encontrado" },
  { cola: "communities", tabla: "communities", yaNoExiste: "Comunidad no encontrada" },
  { cola: "requests", tabla: "purchase_requests", yaNoExiste: "Solicitud no encontrada" },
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
  /** Con que falla, o cual segun la consulta. */
  fallo?: RespuestaFalsa | ((url: URL) => RespuestaFalsa | undefined);
  /** El almacen no contesta, o contesta que no a cada foto. */
  sinFirmas?: "caido" | "negadas";
}

async function abrir(
  pagina: string,
  { rol = "moderator", reportes = [REPORTE], contenido = {}, fallan = [], fallo = FALLO, sinFirmas }: Escena = {},
) {
  /** Los de ese tipo, si la consulta lo pide y el reporte lo dice. */
  const delTipo = (url: URL) => {
    const tipo = url.searchParams.get("target_type")?.replace("eq.", "");
    return reportes.filter(({ target_type }) => !tipo || !target_type || target_type === tipo);
  };
  const base = {
    tablas: { user_roles: [{ role: rol }], reports: delTipo, ...contenido },
    errores: Object.fromEntries(fallan.map((tabla) => [tabla, fallo])),
  };
  const storage = {
    from: () => ({
      createSignedUrls: async (rutas: string[]) => {
        if (sinFirmas === "caido") return { data: null, error: new Error("almacen caido") };
        const negada = sinFirmas === "negadas";
        return {
          data: rutas.map((path) => ({
            path,
            signedUrl: negada ? null : `https://fotos.invalid/${path}`,
            error: negada ? "sin acceso" : null,
          })),
          error: null,
        };
      },
    }),
  };
  // De los reportes, el servidor solo pide los de seguridad infantil.
  const infantiles = reportes.filter(({ reason }) => reason === "child_safety");
  const servidor = { ...base, tablas: { ...base.tablas, reports: infantiles } };
  const conteos: string[] = [];
  const criticos: string[] = [];
  const conFotos = (usuario: { id: string } | null) => {
    const { cliente } = crearSupabaseFalso({
      usuario, ...(usuario ? base : servidor),
      alPedir: ({ recurso, url }) => {
        if (usuario && recurso === "reports") conteos.push(url);
        if (recurso === "critical_reports") criticos.push(url);
        return undefined;
      },
    });
    return { ...cliente, storage };
  };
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
          "@/lib/admin/publicaciones-conservadas",
          "@/lib/precio/leer-unidades",
          "@/lib/admin/reporteros",
          "@/lib/admin/seguridad-infantil",
          "@/lib/chat/attachments",
          "@/lib/comunidades/media",
          "@/lib/comunidades/group-photo",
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
    errores: sentry.captureException.llamadas.map(([error]) => (error as { message?: string } | null)?.message),
    /** Lo que se pidio de los reportes con la sesion. */
    pedidos: conteos.map((url) => new URL(url).searchParams),
    pedidosCriticos: criticos.map((url) => new URL(url).searchParams),
  };
}

const cuantas = (html: string, texto: string) => html.split(texto).length - 1;

for (const { cola, tabla, yaNoExiste } of COLAS) {
  const pagina = `${cola}/page.tsx`;

  test(`${cola}: si no se pueden leer los reportes, no dice que no hay`, async () => {
    const { html, avisados } = await abrir(pagina, { fallan: ["reports"] });
    assert.match(html, /role="alert".*No se pudieron cargar los reportes/);
    assert.doesNotMatch(html, /✅|pendientes|fallo sintetico/);
    assert.deepEqual(avisados, [`reports@${cola.replace("-", "_")}`]);
  });

  test(`${cola}: si no se puede leer lo reportado, no lo da por borrado ni ofrece botones`, async () => {
    const { html, avisados } = await abrir(pagina, { fallan: [tabla] });
    assert.match(html, /No se pudo leer .+\. Recarga la página en un momento\./);
    assert.doesNotMatch(html, /fallo sintetico/);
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
  communities: {
    nombre: "Comunidad de prueba", descripcion: null, foto_path: FOTO_DE_GRUPO, es_privada: true, is_hidden: true,
    archived_at: null, miembros_count: 3, administra: null,
  },
};

for (const [cola, fila] of Object.entries(CON_FOTO)) {
  test(`${cola}: si no se pueden firmar las fotos, quien modera sabe que las hay`, async () => {
    const contenido = { [cola.replace("-", "_")]: [{ id: REPORTADO, ...fila }] };
    for (const [sinFirmas, motivo] of [["caido", "almacen caido"], ["negadas", "sin acceso"]] as const) {
      const rota = await abrir(`${cola}/page.tsx`, { contenido, sinFirmas });
      assert.equal(cuantas(rota.html, "Foto no disponible"), 1, sinFirmas);
      assert.equal(cuantas(rota.html, "BOTONES"), 1, sinFirmas);
      assert.deepEqual(rota.avisados, [`firmar_fotos@${cola.replace("-", "_")}`], sinFirmas);
      assert.deepEqual(rota.errores, [motivo]);
    }

    const bien = await abrir(`${cola}/page.tsx`, { contenido });
    const foto = cola === "communities" ? FOTO_DE_GRUPO : FOTO;
    assert.equal(cuantas(bien.html, `src="https://fotos.invalid/${foto}"`), 1);
    assert.equal(cuantas(bien.html, "Foto no disponible"), 0);
    assert.deepEqual(bien.avisados, []);
  });
}

/** La pagina de criticos lee dos veces la misma tabla: falla solo la que lleva ese filtro. */
const soloFalla = (denunciados: "is.null" | "not.is.null") => (url: URL) =>
  url.searchParams.get("authority_notified_at") === denunciados ? FALLO : undefined;

test("reportes criticos: si no se pueden leer los pendientes, no dice que no hay", async () => {
  const { html, avisados } = await abrir("critical/page.tsx", {
    rol: "admin", fallan: ["critical_reports"], fallo: soloFalla("is.null"),
  });
  assert.match(html, /role="alert".*No se pudieron cargar los reportes críticos/);
  assert.doesNotMatch(html, /Sin reportes críticos pendientes|historial de denuncias|fallo sintetico/);
  assert.deepEqual(avisados, ["critical_reports@pendientes"]);
});

test("reportes criticos: si no se puede leer el historial, lo dice sin tapar los pendientes", async () => {
  const { html, avisados } = await abrir("critical/page.tsx", {
    rol: "admin", fallan: ["critical_reports"], fallo: soloFalla("not.is.null"),
  });
  assert.match(html, /Sin reportes críticos pendientes/);
  assert.match(html, /role="alert"[^>]*>No se pudo cargar el historial de denuncias/);
  assert.doesNotMatch(html, /No se pudieron cargar los reportes|fallo sintetico/);
  assert.deepEqual(avisados, ["critical_reports@historial"]);
});

test("reportes criticos: cada uno dice si su reporte sigue abierto, se resolvió o se desestimó", async () => {
  const critico = (numero: number, status: string) => ({
    id: `00000000-0000-4000-8000-00000000020${numero}`, created_at: "2026-12-21T18:00:00Z", notes: null,
    authority_notified_at: null, authority_notification_reference: null,
    report: { ...REPORTE, target_type: "listing", status },
  });
  const estados = { pending: "Reporte abierto", reviewed: "Reporte abierto", resolved: "Reporte resuelto", dismissed: "Reporte desestimado" };
  for (const [status, dice] of Object.entries(estados)) {
    const { html, pedidosCriticos } = await abrir("critical/page.tsx", { rol: "admin", contenido: { critical_reports: [critico(1, status)] } });
    assert.equal(cuantas(html, dice), 1, status);
    for (const otro of new Set(Object.values(estados))) if (otro !== dice) assert.equal(cuantas(html, otro), 0, `${status}: ${otro}`);
    assert.match(pedidosCriticos[0]?.get("select") ?? "", /report:reports!report_id\([^)]*\bstatus\b/);
  }
});

test("reportes criticos: sin ninguno, lo dice", async () => {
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

test("indice: cuenta la base, sin traer los reportes, y si falla un tipo los demas se siguen contando", async () => {
  const muchos = Array.from({ length: 1200 }, () => ({ target_type: "listing" }));
  const { html, pedidos } = await abrir("page.tsx", { reportes: [...muchos, { target_type: "review" }] });
  assert.match(html, /1200 pendientes/);
  assert.match(html, /1 pendiente</);
  assert.equal(pedidos.length, COLAS.length);
  for (const pedido of pedidos) {
    assert.equal(pedido.get("limit"), "1", "a las 1000 filas PostgREST corta sin avisar");
    assert.equal(pedido.get("status"), "eq.pending");
  }

  const una = await abrir("page.tsx", {
    reportes: muchos, fallan: ["reports"], fallo: (url) => (url.searchParams.get("target_type") === "eq.review" ? FALLO : undefined),
  });
  assert.equal(cuantas(una.html, "No se pudo contar"), 1);
  assert.match(una.html, /1200 pendientes/);
  assert.deepEqual(una.avisados, ["reports@moderation"]);
});

test("indice: si no se pudieron contar los criticos, el admin ve que falta revisarlos", async () => {
  for (const fallo of [SIN_TABLA, FALLO]) {
    const { html, avisados, errores } = await abrir("page.tsx", { rol: "admin", fallan: ["critical_reports"], fallo });
    assert.match(html, /href="\/admin\/moderation\/critical".*No se pudieron contar los reportes críticos/);
    assert.deepEqual(avisados, ["critical_reports@moderation"], String(fallo.status));
    // Lo que llega a Sentry dice que paso.
    assert.deepEqual(errores, ["fallo sintetico"], String(fallo.status));
  }
  // Contesta bien, pero sin el total: tampoco es un cero.
  const sinTotal = await abrir("page.tsx", { rol: "admin", fallan: ["critical_reports"], fallo: { status: 200, body: [] } });
  assert.match(sinTotal.html, /No se pudieron contar los reportes críticos/);
  assert.equal(sinTotal.avisados.length, 1);

  const sinCriticos = await abrir("page.tsx", { rol: "admin" });
  assert.equal(cuantas(sinCriticos.html, "/admin/moderation/critical"), 0);
  const conTres = await abrir("page.tsx", {
    rol: "admin", contenido: { critical_reports: [{ id: "a" }, { id: "b" }, { id: "c" }] },
  });
  assert.match(conTres.html, /3 reportes críticos pendientes de denuncia/);
});
