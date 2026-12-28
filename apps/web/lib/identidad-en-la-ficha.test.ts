/**
 * Quien compra ve en la ficha que quien vende comprobó su identidad.
 *
 * La tarjeta ya sabía pintarlo, pero la página no pedía el dato y nunca salía.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ComponentType, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buscarElementos, cargarReal, sentryEspia } from "./pruebas/cargar-real";

const PERFIL = { id: "v1", nombre: "Ana", trust_level: "nuevo", is_verified: true };
const PUBLICACION = {
  id: "p1", creador_id: "v1", titulo: "Pan de prueba", slug: "pan-de-prueba", categoria: "comida",
  tipo: "producto", estatus: "disponible", created_at: "2026-12-01T12:00:00Z",
  product_categories: [{ is_primary: true, categories: { slug: "comida", nombre: "Comida" } }],
};

/** Del perfil solo contesta las columnas pedidas, como la base. */
function consulta(fila: object | null, perfil: Record<string, unknown> = {}): object {
  let pedidas: string[] = [];
  const cadena: object = new Proxy({}, {
    get: (_objetivo, metodo) => {
      if (metodo === "then") {
        const profiles = Object.fromEntries(Object.entries(perfil).filter(([columna]) => pedidas.includes(columna)));
        const respuesta = Promise.resolve({ data: fila && { ...fila, profiles }, error: null });
        return respuesta.then.bind(respuesta);
      }
      return (columnas: unknown) => {
        const delPerfil = metodo === "select" ? String(columnas).split("profiles!inner(")[1]?.split(")")[0] : undefined;
        if (delPerfil) pedidas = delPerfil.split(",").map((columna) => columna.trim());
        return cadena;
      };
    },
  });
  return cadena;
}

const DetalleMovil = () => null;

async function tarjetaDeQuienVende(is_verified: boolean): Promise<string> {
  const { default: Pagina } = await cargarReal<{ default: (props: object) => Promise<ReactElement> }>("app/(marketplace)/[categoria]/[slug]/page.tsx", {
    stubs: {
      "@sentry/nextjs": sentryEspia(),
      "next/navigation": {},
      "@/lib/supabase/server": {
        createClient: async () => ({
          auth: { getUser: async () => ({ data: { user: { id: "u1" } }, error: null }) },
          from: (tabla: string) => (tabla === "products_services" ? consulta(PUBLICACION, { ...PERFIL, is_verified }) : consulta(null)),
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
  const arbol = await Pagina({ params: Promise.resolve({ categoria: "comida", slug: PUBLICACION.slug }) });
  const [detalle] = buscarElementos(arbol, DetalleMovil);
  assert.ok(detalle, "la página pinta el detalle");
  const seller = detalle.props?.seller;
  const { SellerCardMini } = await cargarReal<{ SellerCardMini: ComponentType<Record<string, unknown>> }>("components/product/seller-card-mini.tsx", {
    stubs: {
      "next/image": { default: () => null },
      "@/components/auth/auth-link": { default: ({ children }: { children: ReactElement }) => createElement("a", null, children) },
    },
  });
  return renderToStaticMarkup(createElement(SellerCardMini, { seller }));
}

test("la ficha dice que quien vende está verificado, y no lo dice de quien no lo está", async () => {
  assert.match(await tarjetaDeQuienVende(true), /aria-label="Vendedor verificado"/);
  assert.doesNotMatch(await tarjetaDeQuienVende(false), /Vendedor verificado/);
});
