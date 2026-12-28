/**
 * Cada página que enseña precios lee por qué se cobran en una sola petición: con todos los ids que ya tiene, y ninguna
 * si no tiene publicaciones. Con una base que todavía no los guarda, sale como si ninguna tuviera.
 *
 * Se cargan las páginas reales con supabase-js de verdad.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buscarElementos, buscarPorProp, cargarReal, sentryEspia } from "../pruebas/cargar-real";
import { crearSupabaseFalso, type Fila, type OpcionesSupabaseFalso } from "../pruebas/supabase-falso";

type Cliente = ReturnType<typeof crearSupabaseFalso>["cliente"];
const YO = "00000000-0000-4000-8000-0000000000a1";
const TIENDA = "00000000-0000-4000-8000-0000000000b1";
const PESTANAS = () => null;
const DETALLE = () => null;
const PERSONA = { id: TIENDA, nombre: "Ana", foto: null, es_vendedor: true, seller_type: null, nombre_negocio: null, trust_level: "nuevo", average_rating: 0, reviews_count: 0 };

const publicacion = (id: string): Fila => ({
  id, creador_id: TIENDA, titulo: id, precio: 6000, imagen_principal: null, categoria: "inmuebles", slug: id, precio_negociable: false,
  modo_precio: "precio", estatus: "disponible", is_hidden: false, created_at: "2026-12-20T12:00:00Z", ventas_count: 0, tipo: "servicio",
  profiles: PERSONA, creador: PERSONA, product_categories: [{ is_primary: true, categories: { slug: "inmuebles", nombre: "Inmuebles" } }],
});

interface Pagina {
  archivo: string;
  props?: object;
  tablas: (filas: Fila[]) => Record<string, Fila[]>;
  rpc?: (filas: Fila[]) => OpcionesSupabaseFalso["rpc"];
  stubs?: (cliente: Cliente) => Record<string, object>;
  reales?: string[];
  /** Lo que llega a la pantalla de cada publicación, en orden. */
  llega: (arbol: ReactElement) => unknown[];
  /** Lo que llega de una por mes, y de una sin unidad. */
  porMes: unknown;
  sola: unknown;
  /** Las que son de una sola publicación. */
  una?: true;
}

const enSuTexto = (arbol: ReactElement) => [...renderToStaticMarkup(arbol).matchAll(/\$6,000[^<]*/g)].map(([texto]) => texto);

const PAGINAS: Record<string, Pagina> = {
  "los resultados del buscador": {
    archivo: "app/(marketplace)/buscar/page.tsx",
    props: { searchParams: Promise.resolve({}) },
    tablas: (filas) => ({ products_services: filas }),
    rpc: (filas) => ({ buscar_publicaciones: () => ({ status: 200, body: [{ total: filas.length, ids: filas.map(({ id }) => id) }] }) }),
    stubs: () => ({
      "next/headers": { cookies: async () => ({ get: () => undefined }) },
      "@/lib/session-auth": { usuarioOInvitado: async () => null },
      "@/lib/university-data": { getViewerUniversity: async () => null, getUniversitySellerIds: async () => [] },
    }),
    reales: ["@/lib/catalogo/buscar-publicaciones", "@/lib/geo/radius", "@/lib/geo/location-storage", "@/lib/geo/orden-por-cercania", "@/lib/university"],
    llega: (arbol) => buscarPorProp(arbol, "metricSurface", "buscar").map(({ unidadPrecio }) => unidadPrecio),
    porMes: "mes", sola: undefined,
  },
  favoritos: {
    archivo: "app/(marketplace)/favoritos/page.tsx",
    tablas: (filas) => ({ favorites: filas.map((fila) => ({ id: `f-${fila.id}`, producto_id: fila.id, products_services: fila })) }),
    reales: ["./clasificar-favorito"],
    llega: (arbol) => buscarPorProp(arbol, "isFavorite", true).map(({ unidadPrecio }) => unidadPrecio),
    porMes: "mes", sola: undefined,
  },
  "una tienda": {
    archivo: "app/(marketplace)/vendedor/[id]/page.tsx",
    props: { params: Promise.resolve({ id: TIENDA }) },
    tablas: (filas) => ({ profiles: [PERSONA], products_services: filas }),
    stubs: () => ({ "../../perfil/profile-tabs": { ProfileTabs: PESTANAS }, "@/lib/lealtad/datos": { membresiaPropiaEn: async () => null, programaActivoDe: async () => null } }),
    reales: ["@/lib/perfil/resenas"],
    llega: (arbol) => (buscarElementos(arbol, PESTANAS)[0]?.props?.products as Fila[]).map(({ unidad_precio }) => unidad_precio),
    porMes: "mes", sola: undefined,
  },
  "«Mis publicaciones»": {
    archivo: "app/seller/listings/page.tsx",
    tablas: (filas) => ({ products_services: filas }),
    reales: ["@/lib/precio/unidad-del-precio"],
    llega: enSuTexto,
    porMes: "$6,000 por mes", sola: "$6,000",
  },
  "las reportadas, en moderación": {
    archivo: "app/admin/moderation/listings/page.tsx",
    tablas: (filas) => ({
      reports: filas.map(({ id }) => ({ id: `r-${id}`, reason: "spam", description: null, status: "pending", created_at: "2026-12-21T18:00:00Z", target_id: id, reporter_id: null })),
      products_services: filas,
    }),
    stubs: (cliente) => ({
      "@/lib/auth/require-admin-or-moderator-page": { requireAdminOrModeratorPage: async () => ({ supabase: cliente, isAdmin: false }) },
      "@/lib/admin/reporteros": { reporterosPorId: async () => new Map(), nombreDeReportero: () => "Ana" },
      "@/lib/admin/seguridad-infantil": { reportadosPorSeguridadInfantil: async () => new Set() },
    }),
    reales: ["@/lib/precio/unidad-del-precio"],
    llega: enSuTexto,
    porMes: "$6,000 por mes", sola: "$6,000",
  },
  "una cita": {
    archivo: "app/(marketplace)/citas/[id]/page.tsx",
    props: { params: Promise.resolve({ id: "c1" }) },
    tablas: ([fila]) => ({
      appointments: [{
        id: "c1", product_id: fila?.id, appointment_date: "2026-12-22", appointment_start: "17:00:00", appointment_end: "18:00:00", status: "confirmed",
        notes: null, buyer_id: YO, seller_id: TIENDA, created_at: "2026-12-20T18:00:00Z", products_services: fila, buyer: { ...PERSONA, id: YO }, seller: PERSONA,
      }],
    }),
    stubs: () => ({ "@/lib/citas/publicaciones": { publicacionesDeCitas: async () => new Map() } }),
    reales: ["@/lib/citas/pasada", "@/lib/comunidades/eventos/hora-puebla"],
    llega: (arbol) => buscarPorProp(arbol, "amount", 6000).map(({ unidad }) => unidad),
    porMes: "mes", sola: null, una: true,
  },
  "la ficha": {
    archivo: "app/(marketplace)/[categoria]/[slug]/page.tsx",
    props: { params: Promise.resolve({ categoria: "inmuebles", slug: "p1" }) },
    tablas: (filas) => ({ products_services: filas }),
    stubs: () => ({
      "@/lib/supabase/admin": { createAdminClient: () => ({}) },
      "@/lib/geo/ubicacion-publica-servidor": { leerUbicacionPublica: async () => ({ estado: "ok", ubicacion: { disponible: false, precision: "aproximada", revision: null, decimales: 2 } }) },
      "@/lib/reviews/read": { readSellerReviews: async () => ({ reviews: [], summary: null, own_local_review: null }) },
      "@/components/product/product-detail-mobile": { ProductDetailMobile: DETALLE },
      "@/components/product/product-detail-desktop": { ProductDetailDesktop: DETALLE },
    }),
    reales: ["react", "@/lib/public-product", "@/lib/geo/ubicacion-publica", "@/lib/navigation/ruta-de-ficha", "@/lib/auth/acceso-invitado", "@/lib/comunidades/eventos/hora-puebla"],
    // El detalle del teléfono y el de la computadora son la misma publicación.
    llega: (arbol) => [...new Set(buscarElementos(arbol, DETALLE).map(({ props }) => (props?.product as Fila).unidad_precio))],
    porMes: "mes", sola: null, una: true,
  },
};

const Enlace = ({ children }: { children?: ReactNode }) => children;

/** Abre la página; `unidades` es lo que contesta la base, o nada si todavía no tiene la función. */
async function abrir(pagina: Pagina, ids: string[], unidades?: Array<{ id: string; unidad_precio: string }>) {
  const filas = ids.map(publicacion);
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: { id: YO }, tablas: pagina.tablas(filas),
    rpc: { autor_vetado_para_mi: () => ({ status: 200, body: false }), ...pagina.rpc?.(filas), ...(unidades && { unidades_de_precio: () => ({ status: 200, body: unidades }) }) },
  });
  const sentry = sentryEspia();
  const seFue = () => assert.fail("la página se fue a otra parte");
  const { default: Pagina } = await cargarReal<{ default: (props: object) => Promise<ReactElement> }>(pagina.archivo, {
    stubs: {
      "@sentry/nextjs": sentry, "next/navigation": { redirect: seFue, notFound: seFue }, "next/link": { default: Enlace },
      "@/lib/supabase/server": { createClient: async () => cliente }, ...pagina.stubs?.(cliente),
    },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/catalogo/estado-consulta", "@/lib/precio/leer-unidades", ...(pagina.reales ?? [])] },
  });
  const arbol = await Pagina(pagina.props ?? {});
  assert.ok(isValidElement(arbol));
  return {
    llega: pagina.llega(arbol),
    pedidas: peticiones.filter(({ recurso }) => recurso === "rpc/unidades_de_precio").map(({ cuerpo }) => (cuerpo as { p_ids: string[] }).p_ids),
    avisos: [...sentry.captureException.llamadas, ...sentry.captureMessage.llamadas].length,
  };
}

for (const [nombre, pagina] of Object.entries(PAGINAS)) {
  const ids = pagina.una ? ["p1"] : ["p1", "p2", "p3"];
  const sinUnidad = ids.map(() => pagina.sola);

  test(`${nombre}: una petición para todas, y cada una enseña la suya`, async () => {
    const { llega, pedidas, avisos } = await abrir(pagina, ids, [{ id: "p1", unidad_precio: "mes" }]);
    assert.deepEqual(pedidas, [ids]);
    assert.deepEqual([llega, avisos], [[pagina.porMes, ...sinUnidad.slice(1)], 0]);
  });

  test(`${nombre}: con una base que todavía no las guarda, sale igual y sin avisar`, async () => {
    const { llega, avisos } = await abrir(pagina, ids);
    assert.deepEqual([llega, avisos], [pagina.una ? [undefined] : sinUnidad, 0]);
  });

  if (!pagina.una) test(`${nombre}: sin publicaciones no pide nada`, async () => {
    assert.deepEqual((await abrir(pagina, [], [])).pedidas, []);
  });
}
