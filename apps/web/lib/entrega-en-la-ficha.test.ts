/**
 * Lo que la ficha dice de la entrega: la opción que eligió quien vende.
 *
 * La celda ENTREGA solo conocía «pickup» y «envio», los valores de antes de
 * 20260411000003, y todo lo demás caía en «Pickup / envio»: también un servicio
 * en línea o un punto de encuentro. Al texto le añadía «hasta 5 km», un alcance
 * que nadie había elegido.
 *
 * Aquí corre la página real con la fila de la base, y la fila de datos real
 * pinta lo que la página le pasa.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ComponentType, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buscarElementos, cargarReal, sentryEspia } from "./pruebas/cargar-real";

const PUBLICACION = {
  id: "p1", creador_id: "v1", titulo: "Pan de prueba", slug: "pan-de-prueba", categoria: "comida",
  tipo: "producto", estatus: "disponible", created_at: "2026-12-01T12:00:00Z", delivery_radius_km: 5,
  profiles: { id: "v1", nombre: "Ana" },
  product_categories: [{ is_primary: true, categories: { slug: "comida", nombre: "Comida" } }],
};

/** Contesta lo mismo se encadenen los filtros que se encadenen. */
function consulta(data: unknown): object {
  const respuesta = Promise.resolve({ data, error: null });
  const cadena: object = new Proxy({}, {
    get: (_objetivo, metodo) => (metodo === "then" ? respuesta.then.bind(respuesta) : () => cadena),
  });
  return cadena;
}

const DetalleMovil = () => null;
let tipoEntrega: string | null = null;

const pagina = cargarReal<{ default: (props: object) => Promise<ReactElement> }>("app/(marketplace)/[categoria]/[slug]/page.tsx", {
  stubs: {
    "@sentry/nextjs": sentryEspia(),
    "next/navigation": {},
    "@/lib/supabase/server": {
      createClient: async () => ({
        auth: { getUser: async () => ({ data: { user: { id: "u1" } }, error: null }) },
        from: (tabla: string) => consulta(tabla === "products_services" ? { ...PUBLICACION, tipo_entrega: tipoEntrega } : null),
      }),
    },
    "@/lib/supabase/admin": { createAdminClient: () => ({}) },
    "@/lib/geo/ubicacion-publica-servidor": {
      leerUbicacionPublica: async () => ({ estado: "ok", ubicacion: { disponible: false, precision: "aproximada", revision: null, decimales: 2 } }),
    },
    "@/lib/reviews/read": { readSellerReviews: async () => ({ reviews: [], summary: null, own_local_review: null }) },
    "@/components/product/product-detail-mobile": { ProductDetailMobile: DetalleMovil },
  },
  aislarEntrada: {
    reales: [
      "react", "@vicino/shared", "@/lib/public-product", "@/lib/geo/ubicacion-publica",
      "@/lib/navigation/ruta-de-ficha", "@/lib/auth/acceso-invitado", "@/lib/og-image",
      "@/lib/comunidades/eventos/hora-puebla",
    ],
  },
});
const fila = cargarReal<{ SpecRow: ComponentType<Record<string, unknown>> }>("components/product/spec-row.tsx");

/** El texto que la página pasa a la ficha y el que se lee en la celda ENTREGA (null si no hay celda). */
async function entregaCon(valor: string | null): Promise<{ texto: unknown; celda: string | null }> {
  tipoEntrega = valor;
  const { default: Pagina } = await pagina;
  const arbol = await Pagina({ params: Promise.resolve({ categoria: "comida", slug: PUBLICACION.slug }) });
  const [detalle] = buscarElementos(arbol, DetalleMovil);
  assert.ok(detalle, "la página pinta el detalle");
  const texto = detalle.props?.deliveryLabel;
  const { SpecRow } = await fila;
  const html = renderToStaticMarkup(createElement(SpecRow, {
    estado: null, deliveryLabel: texto, createdAt: PUBLICACION.created_at, tipo: "producto",
  }));
  const celdas = html.replace(/<[^>]+>/g, "\n").split("\n").filter(Boolean);
  const titulo = celdas.indexOf("ENTREGA");
  return { texto, celda: titulo < 0 ? null : (celdas[titulo + 1] ?? null) };
}

/**
 * Escritas aquí y no leídas de DELIVERY_OPTIONS: si se quita una de esa lista,
 * las publicaciones que ya la tienen se quedan sin celda.
 */
const OPCIONES: readonly (readonly [valor: string, texto: string])[] = [
  ["punto_encuentro", "Punto de encuentro seguro"],
  ["entrega_domicilio", "Entrega a domicilio"],
  ["paqueteria", "Envío por paquetería"],
  ["recoger_local", "Recoger en local / tienda"],
  ["solo_digital", "Solo digital (archivos, links)"],
  ["domicilio_cliente", "A domicilio del cliente"],
  ["en_linea", "En línea / remoto"],
  ["acordar_chat", "Acordar por chat"],
];

/** Las de antes de 20260411000003: ya no se ofrecen, pero quedan publicaciones que las tienen. */
const ANTERIORES: typeof OPCIONES = [
  ["pickup", "Recoger en punto local"],
  ["envio", "Envío disponible"],
  ["ambos", "Recoger en punto local o envío"],
];

for (const [value, label] of [...OPCIONES, ...ANTERIORES]) {
  test(`«${value}» se lee «${label}», sin un alcance que nadie eligió`, async () => {
    assert.deepEqual(await entregaCon(value), { texto: label, celda: label });
  });
}

test("sin una opción conocida no se inventa ninguna: la celda no sale", async () => {
  for (const valor of [null, "otra"]) {
    assert.equal((await entregaCon(valor)).celda, null, String(valor));
  }
});
