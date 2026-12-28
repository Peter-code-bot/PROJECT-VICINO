/**
 * Con ubicación, el buscador enseña primero lo más cercano. Quien elige otro
 * orden lo conserva, y sin ubicación sigue saliendo primero lo más nuevo.
 *
 * Corre la página real con supabase-js de verdad y mira qué orden y qué página le
 * pide a buscar_publicaciones. Que la base los cumpla (los empates, lo que no tiene
 * precio, la categoría principal) lo prueba scripts/test-buscar-por-paginas-sql.ts.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarPorProp, cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type Fila } from "../../../lib/pruebas/supabase-falso";

type Pagina = { default: (props: { searchParams: Promise<Record<string, string>> }) => Promise<unknown> };
type Pedido = { p_orden: string; p_desde: number; p_cuantas: number; p_categoria?: string; p_lat?: number; p_lng?: number };

const REALES = ["@vicino/shared", "@/lib/catalogo/buscar-publicaciones", "@/lib/geo/radius", "@/lib/geo/location-storage", "@/lib/geo/punto-en-direccion", "@/lib/geo/orden-por-cercania", "@/lib/catalogo/estado-consulta", "@/lib/university", "@/lib/precio/leer-unidades"];
const CENTRO = "19.0437,-98.1987";

const fila = (id: string): Fila => ({
  id, titulo: id, precio: 10, imagen_principal: null, categoria: "comida", slug: id, precio_negociable: false, modo_precio: "fijo",
  profiles: null, product_categories: [],
});

/** `enOrden`: las que cumplen, como las ordena la base; de ahí corta la página que le piden. */
async function buscar(params: Record<string, string>, { ubicacion, enOrden = [] }: { ubicacion?: string; enOrden?: string[] } = {}) {
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: null,
    tablas: {
      categories: [{ activo: true }],
      // PostgREST no promete orden: aquí llegan al revés de como se pidieron.
      products_services: (url) => (/^in\.\((.*)\)$/.exec(url.searchParams.get("id") ?? "")?.[1]?.split(",") ?? []).reverse().map(fila),
    },
    rpc: {
      buscar_publicaciones: (cuerpo) => {
        const { p_desde, p_cuantas } = cuerpo as Pedido;
        return { status: 200, body: [{ total: enOrden.length, ids: enOrden.slice(p_desde, p_desde + p_cuantas) }] };
      },
    },
  });
  const { default: Buscar } = await cargarReal<Pagina>("app/(marketplace)/buscar/page.tsx", {
    stubs: {
      "@sentry/nextjs": sentryEspia(),
      "next/headers": { cookies: async () => ({ get: (nombre: string) => (nombre === "vicino_location" && ubicacion ? { value: ubicacion } : undefined) }) },
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/lib/session-auth": { usuarioOInvitado: async () => null },
      "@/lib/university-data": { getViewerUniversity: async () => null, getUniversitySellerIds: async () => [] },
    },
    aislarEntrada: { reales: REALES },
  });
  const pantalla = await Buscar({ searchParams: Promise.resolve(params) });
  const pedidos = peticiones.filter(({ recurso }) => recurso === "rpc/buscar_publicaciones").map(({ cuerpo }) => cuerpo as Pedido);
  assert.equal(pedidos.length, 1, "pide la página una sola vez");
  const { p_orden, p_categoria, p_lat, p_lng } = pedidos[0]!;
  return {
    pide: [p_orden, p_categoria, p_lat, p_lng],
    tarjetas: buscarPorProp(pantalla, "metricSurface", params.category ? "categoria" : "buscar").map(({ id }) => id),
  };
}

test("con ubicación guardada, o la de la dirección de la página, primero lo más cercano", async () => {
  const enOrden = ["cafe", "tacos", "pan"];
  assert.deepEqual(await buscar({}, { ubicacion: CENTRO, enOrden }), { pide: ["nearest", undefined, 19.0437, -98.1987], tarjetas: enOrden });
  assert.deepEqual(await buscar({ q: "mesa", lat: "19.0437", lng: "-98.1987" }, { enOrden }), { pide: ["nearest", undefined, 19.044, -98.199], tarjetas: enOrden });
  assert.deepEqual(await buscar({ category: "comida" }, { ubicacion: CENTRO, enOrden }), { pide: ["nearest", "comida", 19.0437, -98.1987], tarjetas: enOrden });
});

test("el orden que alguien elige se respeta con ubicación, también dentro de una categoría", async () => {
  for (const sort of ["newest", "price_asc", "price_desc", "most_sold"]) {
    assert.deepEqual((await buscar({ sort }, { ubicacion: CENTRO })).pide, [sort, undefined, 19.0437, -98.1987]);
    assert.deepEqual((await buscar({ sort, category: "comida" }, { ubicacion: CENTRO })).pide, [sort, "comida", 19.0437, -98.1987]);
  }
});

test("sin ubicación, primero lo más nuevo, aunque el enlace pida lo más cercano", async () => {
  assert.deepEqual((await buscar({})).pide, ["newest", undefined, undefined, undefined]);
  assert.deepEqual((await buscar({ sort: "nearest" })).pide, ["newest", undefined, undefined, undefined]);
  assert.deepEqual((await buscar({ sort: "nearest", category: "comida" })).pide, ["newest", "comida", undefined, undefined]);
});

test("al pasar de página sigue donde se quedó: ninguna se repite ni falta", async () => {
  const todas = Array.from({ length: 45 }, (_, i) => `p${i + 1}`);
  for (const filtro of [{}, { category: "comida" }] as Record<string, string>[]) {
    const paginas: unknown[][] = [];
    for (const page of ["1", "2", "3"]) paginas.push((await buscar({ ...filtro, page }, { ubicacion: CENTRO, enOrden: todas })).tarjetas);
    assert.deepEqual(paginas.map(({ length }) => length), [20, 20, 5]);
    assert.deepEqual(paginas.flat(), todas);
  }
});
