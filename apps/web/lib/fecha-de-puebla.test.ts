/**
 * Las fechas llevan el dia de Puebla, las pinte el servidor o el telefono.
 *
 * VICINO-WEB-1 («Hydration Error»): Vercel corre en UTC y el telefono en hora
 * de Puebla. Una publicacion de las 22:19 del 25 de septiembre salia «26 sep
 * 2026» en el HTML y «25 sep 2026» al hidratar; React descartaba lo que mando
 * el servidor y volvia a pintar la ficha entera.
 *
 * Cada prueba pinta lo mismo con la zona del servidor y con la del telefono.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createElement, type ComponentType, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal } from "./pruebas/cargar-real";

/** 25 de septiembre, 22:19 en Puebla: en UTC ya es 26. */
const DE_NOCHE = "2026-09-26T04:19:00Z";

async function enZona<T>(zona: string, hacer: () => Promise<T>): Promise<T> {
  const antes = process.env.TZ;
  process.env.TZ = zona;
  try {
    return await hacer();
  } finally {
    if (antes === undefined) delete process.env.TZ;
    else process.env.TZ = antes;
  }
}

async function enLasDos<T>(hacer: () => Promise<T>): Promise<{ servidor: T; telefono: T }> {
  return { servidor: await enZona("UTC", hacer), telefono: await enZona("America/Mexico_City", hacer) };
}

/**
 * Una copia de @vicino/shared por zona. Un Intl.DateTimeFormat de modulo se
 * queda con la zona que habia al crearlo: con una sola copia, la primera
 * serviria para las dos y nada fallaria.
 */
const copias = new Map<string | undefined, Promise<typeof import("@vicino/shared")>>();
function compartido(): Promise<typeof import("@vicino/shared")> {
  const zona = process.env.TZ;
  const copia = copias.get(zona) ?? cargarReal<typeof import("@vicino/shared")>("../../packages/shared/src/index.ts");
  copias.set(zona, copia);
  return copia;
}

/** Un cliente de Supabase con sesion que contesta `filas` a cualquier lectura encadenada. */
function supabaseCon(filas: unknown[]) {
  const respuesta = Promise.resolve({ data: filas, error: null });
  const consulta: unknown = new Proxy({}, {
    get: (_objetivo, clave) => (clave === "then" ? respuesta.then.bind(respuesta) : () => consulta),
  });
  return {
    auth: { getUser: async () => ({ data: { user: { id: "00000000-0000-4000-8000-00000000000a" } } }) },
    from: () => consulta,
  };
}

const SIN_PINTAR = () => null;
const ENLACE = { "next/link": { default: ({ children }: { children?: unknown }) => children } };

/** Una pagina de servidor del panel del vendedor con la fila que le devuelve la base. */
const paginaDelVendedor = (ruta: string, fila: object, propios: Record<string, object> = {}) => async () => {
  const { default: Pagina } = await cargarReal<{ default: () => Promise<ReactElement> }>(ruta, {
    stubs: {
      "@vicino/shared": await compartido(),
      "@/lib/supabase/server": { createClient: async () => supabaseCon([fila]) },
      "next/navigation": { redirect: () => assert.fail("no deberia redirigir") },
      ...ENLACE,
      ...propios,
    },
  });
  return renderToStaticMarkup(await Pagina());
};

test("formatDate da el dia de Puebla, tambien al cruzar de año", async () => {
  const { servidor, telefono } = await enLasDos(async () => {
    const { formatDate } = await compartido();
    return [formatDate(DE_NOCHE), formatDate("2026-01-01T03:00:00Z"), formatDate("2026-10-21T18:00:00Z")];
  });
  assert.deepEqual(servidor, telefono);
  assert.deepEqual(servidor, ["25 sep 2026", "31 dic 2025", "21 oct 2026"]);
});

test("la ficha pinta «Publicado» igual en el servidor y en el telefono", async () => {
  const { servidor, telefono } = await enLasDos(async () => {
    const { SpecRow } = await cargarReal<{ SpecRow: ComponentType<Record<string, unknown>> }>("components/product/spec-row.tsx", {
      stubs: { "@vicino/shared": await compartido() },
    });
    return renderToStaticMarkup(createElement(SpecRow, { estado: "nuevo", deliveryLabel: "Mano a mano", createdAt: DE_NOCHE, tipo: "producto" }));
  });
  assert.equal(servidor, telefono);
  assert.match(servidor, /25 sep 2026/);
});

test("las reseñas del vendedor se pintan igual en el servidor y en el telefono", async () => {
  const resena = {
    id: "r1", rating: 5, comentario: "Bien", respuesta: null, respuesta_fecha: null, created_at: DE_NOCHE,
    profiles: { nombre: "Sintetico" }, products_services: null,
  };
  const { servidor, telefono } = await enLasDos(async () => {
    const { ReviewTabs } = await cargarReal<{ ReviewTabs: ComponentType<Record<string, unknown>> }>("app/seller/reviews/review-tabs.tsx", {
      stubs: { "@vicino/shared": await compartido(), ...ENLACE, "./respond-form": { RespondForm: SIN_PINTAR } },
    });
    return renderToStaticMarkup(createElement(ReviewTabs, { received: [resena], given: [], pending: [], currentUserId: "u1" }));
  });
  assert.equal(servidor, telefono);
  assert.match(servidor, /25\/09\/26/);
});

test("«Mis ventas» y «Mis publicaciones» muestran el dia de Puebla", async () => {
  const venta = { id: "v1", status: "cancelled", created_at: DE_NOCHE, precio_acordado: 100, cantidad: 1, products_services: { titulo: "Sintetico" }, buyer: null };
  const publicacion = { id: "p1", titulo: "Sintetico", precio: 100, modo_precio: "fijo", estatus: "disponible", categoria: "comida", slug: "sintetico", created_at: DE_NOCHE, product_categories: [] };
  const paginas = [
    paginaDelVendedor("app/seller/ventas/page.tsx", venta),
    paginaDelVendedor("app/seller/listings/page.tsx", publicacion, { "./listing-actions": { ListingActions: SIN_PINTAR } }),
  ];
  for (const pagina of paginas) assert.match(await enZona("UTC", pagina), /25\/09\/26/);
});

test("un cupon sigue mostrando el dia de vencimiento que eligio el vendedor", async () => {
  // Se elige en un <input type="date"> y se guarda como medianoche UTC: es un
  // dia, no un instante. En hora de Puebla saldria el dia anterior.
  const cupon = {
    id: "c1", codigo: "FIN", activo: true, tipo_descuento: "porcentaje", valor: 10,
    fecha_expiracion: "2026-12-31T00:00:00+00:00", usos_maximos: null, usos_actuales: 0,
  };
  const pagina = paginaDelVendedor("app/seller/cupones/page.tsx", cupon, { "./coupon-actions": { CouponActions: SIN_PINTAR } });
  assert.match(await enZona("UTC", pagina), /Expira: 31 dic 2026/);
});
