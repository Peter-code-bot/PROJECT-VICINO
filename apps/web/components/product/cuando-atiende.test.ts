/**
 * Qué días da citas quien vende: lo que dice la ficha y lo que recibe la hoja de agendar. Corre la página real. Los días
 * van en su propia consulta, así que sin ellos la ficha sale igual.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ComponentType, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buscarElementos, cargarReal, espia, sentryEspia } from "../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type RespuestaFalsa } from "../../lib/pruebas/supabase-falso";

const SERVICIO = {
  id: "p1", creador_id: "v1", titulo: "Corte", slug: "corte", categoria: "belleza", tipo: "servicio", estatus: "disponible",
  created_at: "2026-12-01T12:00:00Z", allow_appointments: true,
  appointment_start_time: "09:00:00", appointment_end_time: "18:00:00", appointment_duration_minutes: 60,
  profiles: { id: "v1", nombre: "Ana" }, product_categories: [{ is_primary: true, categories: { slug: "belleza", nombre: "Belleza" } }],
};
const ENTRE_SEMANA = [1, 2, 3, 4, 5];
const conDias = (appointment_days: number[] | null): RespuestaFalsa => ({ status: 200, body: [{ appointment_days }] });

const Movil = () => null;
const Escritorio = () => null;

/** Los días que la página pasa a la ficha del teléfono y a la de la computadora. */
async function ficha(dias: RespuestaFalsa, cambios: object = {}) {
  const reportarError = espia();
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: { id: "u1" },
    tablas: { products_services: [{ ...SERVICIO, ...cambios }], coupons: [], favorites: [] },
    alPedir: ({ recurso, url }) =>
      (recurso === "products_services" && new URL(url).searchParams.get("select") === "appointment_days" ? dias : undefined),
  });
  const { default: Pagina } = await cargarReal<{ default: (props: object) => Promise<ReactElement> }>("app/(marketplace)/[categoria]/[slug]/page.tsx", {
    stubs: {
      "@sentry/nextjs": sentryEspia(),
      "next/navigation": {},
      "@/lib/observability/reportar": { reportarError },
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/lib/supabase/admin": { createAdminClient: () => ({}) },
      "@/lib/geo/ubicacion-publica-servidor": {
        leerUbicacionPublica: async () => ({ estado: "ok", ubicacion: { disponible: false, precision: "aproximada", revision: null, decimales: 2 } }),
      },
      "@/lib/reviews/read": { readSellerReviews: async () => ({ reviews: [], summary: null, own_local_review: null }) },
      "@/components/product/product-detail-mobile": { ProductDetailMobile: Movil },
      "@/components/product/product-detail-desktop": { ProductDetailDesktop: Escritorio },
    },
    aislarEntrada: {
      reales: [
        "react", "@vicino/shared", "@/lib/public-product", "@/lib/geo/ubicacion-publica", "@/lib/navigation/ruta-de-ficha",
        "@/lib/auth/acceso-invitado", "@/lib/og-image", "@/lib/comunidades/eventos/hora-puebla", "@/lib/citas/leer-dias-de-atencion",
      ],
    },
  });
  const arbol = await Pagina({ params: Promise.resolve({ categoria: SERVICIO.categoria, slug: SERVICIO.slug }) });
  const [movil, escritorio] = [Movil, Escritorio].map((detalle) => {
    const [pintado] = buscarElementos(arbol, detalle);
    assert.ok(pintado, "la ficha sale");
    return (pintado.props?.product as { appointment_days?: number[] | null }).appointment_days;
  });
  assert.deepEqual(movil, escritorio);
  return { dias: movil, reportados: reportarError.llamadas.length, consultas: peticiones.filter(({ recurso }) => recurso === "products_services").length };
}

test("la página lee los días de quien da citas", async () => {
  assert.deepEqual(await ficha(conDias(ENTRE_SEMANA)), { dias: ENTRE_SEMANA, reportados: 0, consultas: 2 });
  assert.deepEqual(await ficha(conDias(null)), { dias: null, reportados: 0, consultas: 2 });
});

test("en una base que todavía no guarda los días, la ficha sale y son todos", async () => {
  const sinColumna = { status: 400, body: { code: "42703", message: "column products_services.appointment_days does not exist" } };
  assert.deepEqual(await ficha(sinColumna), { dias: null, reportados: 0, consultas: 2 });
});

test("si no se pueden leer, la ficha sale y no se hace pasar por «todos»", async () => {
  assert.deepEqual(await ficha({ status: 500, body: { code: "XX000", message: "fallo de prueba" } }), { dias: undefined, reportados: 1, consultas: 2 });
});

test("sin citas no se piden", async () => {
  for (const allow_appointments of [false, null]) {
    assert.deepEqual(await ficha(conDias(ENTRE_SEMANA), { allow_appointments }), { dias: undefined, reportados: 0, consultas: 1 });
  }
});

/** Lo que se lee en la ficha; vacío si no dice nada. */
async function frase(cambios: object): Promise<string> {
  const { CuandoAtiende } = await cargarReal<{ CuandoAtiende: ComponentType<{ product: object }> }>("components/product/cuando-atiende.tsx");
  return renderToStaticMarkup(createElement(CuandoAtiende, { product: { ...SERVICIO, ...cambios } })).replace(/<[^>]+>/g, "");
}

test("la ficha dice qué días atiende, en corto", async () => {
  assert.equal(await frase({ appointment_days: ENTRE_SEMANA }), "Atiende de lunes a viernes, de 9 a 18 h");
  assert.equal(await frase({ appointment_days: null }), "Atiende todos los días, de 9 a 18 h");
});

test("y calla si no da citas, si no se pudieron leer los días o si el horario está sin llenar", async () => {
  for (const cambios of [
    { appointment_days: ENTRE_SEMANA, allow_appointments: false },
    { appointment_days: undefined },
    { appointment_days: null, appointment_start_time: "00:00:00", appointment_end_time: "00:00:00" },
  ]) {
    assert.equal(await frase(cambios), "", JSON.stringify(cambios));
  }
});

for (const [archivo, componente] of [["mobile", "ProductDetailMobile"], ["desktop", "ProductDetailDesktop"]] as const) {
  test(`${componente}: lo ven quien visita y quien vende, y la hoja de agendar recibe los días`, async () => {
    const CuandoAtiende = () => null;
    const AppointmentButton = () => null;
    const modulo = await cargarReal<Record<string, (props: object) => unknown>>(`components/product/product-detail-${archivo}.tsx`, {
      stubs: {
        "next/navigation": { usePathname: () => "/belleza/corte", useRouter: () => ({}), useSearchParams: () => new URLSearchParams() },
        "@/lib/chat/entrada-chat": { enlaceAlChat: () => ({}), textoDeCompra: () => "" },
        "@/lib/price-mode": { priceFallbackLabel: () => "" },
        "./cuando-atiende": { CuandoAtiende }, "./appointment-button": { AppointmentButton },
      },
      aislarEntrada: { reales: [] },
    });
    const product = { ...SERVICIO, appointment_days: ENTRE_SEMANA };
    for (const isOwner of [false, true]) {
      const arbol = modulo[componente]!({ product, seller: { id: "v1" }, user: { id: "u1" }, isOwner });
      assert.deepEqual(buscarElementos(arbol, CuandoAtiende).map(({ props }) => props?.product), [product]);
      const botones = buscarElementos(arbol, AppointmentButton).map(({ props }) => (props?.product as typeof product).appointment_days);
      assert.deepEqual(botones, isOwner ? [] : [ENTRE_SEMANA]);
    }
  });
}
