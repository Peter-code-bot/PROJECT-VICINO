/**
 * Con ubicación, el buscador enseña primero lo más cercano. Quien elige otro
 * orden lo conserva, y sin ubicación sigue saliendo primero lo más nuevo.
 *
 * Corre la página real con supabase-js de verdad y mira lo que le pide a la base:
 * con qué opciones llama a search_nearby_products_v4 y en qué orden quiere las filas.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarPorProp, cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type Fila, type OpcionesSupabaseFalso } from "../../../lib/pruebas/supabase-falso";

type Pagina = { default: (props: { searchParams: Promise<Record<string, string>> }) => Promise<unknown> };

const REALES = ["@vicino/shared", "@/lib/catalogo/buscar-publicaciones", "@/lib/geo/radius", "@/lib/geo/location-storage", "@/lib/geo/orden-por-cercania", "@/lib/catalogo/estado-consulta", "@/lib/university", "@/lib/perfil/cuentas-de-publicaciones", "@/lib/precio/leer-unidades"];
const CENTRO = "19.0437,-98.1987";

const fila = (id: string, dia: number): Fila => ({
  id, titulo: id, precio: 10, imagen_principal: null, categoria: "comida", slug: id, precio_negociable: false, modo_precio: "fijo",
  created_at: `2026-12-${dia}T12:00:00Z`, ventas_count: 0, tipo: "producto", profiles: null, product_categories: [],
});

interface Caso {
  ubicacion?: string;
  tablas?: Record<string, Fila[]>;
  /** Lo que contesta la base cuando se le pide por distancia y cuando no. */
  cercanas?: Fila[];
  recientes?: Fila[];
  alPedir?: OpcionesSupabaseFalso["alPedir"];
}

async function buscar(params: Record<string, string>, { ubicacion, tablas, cercanas = [], recientes = [], alPedir }: Caso = {}) {
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: null,
    tablas,
    alPedir,
    rpc: {
      search_nearby_products_v4: (cuerpo) =>
        ({ status: 200, body: (cuerpo as { sort_by_distance?: boolean }).sort_by_distance ? cercanas : recientes }),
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
  const consulta = peticiones.find(({ recurso }) => recurso === "rpc/search_nearby_products_v4" || recurso === "products_services");
  assert.ok(consulta, "pidió publicaciones");
  const { sort_by_distance, result_limit, sin_limite } = (consulta.cuerpo ?? {}) as Record<string, unknown>;
  return {
    recurso: consulta.recurso,
    opciones: { sort_by_distance, result_limit, sin_limite },
    orden: new URL(consulta.url).searchParams.get("order"),
    tarjetas: buscarPorProp(pantalla, "metricSurface", params.category ? "categoria" : "buscar").map(({ id }) => id),
  };
}

const LAS_MAS_CERCANAS = {
  recurso: "rpc/search_nearby_products_v4",
  opciones: { sort_by_distance: true, result_limit: 300, sin_limite: undefined },
  orden: "distance_meters.asc,created_at.desc.nullslast,id.desc",
  tarjetas: ["cafe", "pan"],
};
const CERCANAS = [fila("cafe", 19), fila("pan", 21)];
const DE_LA_ZONA = {
  recurso: "rpc/search_nearby_products_v4",
  opciones: { sort_by_distance: undefined, result_limit: undefined, sin_limite: true },
  tarjetas: [],
};
const DE_TODO_MEXICO = {
  recurso: "products_services",
  opciones: { sort_by_distance: undefined, result_limit: undefined, sin_limite: undefined },
  orden: "created_at.desc.nullslast,id.desc",
  tarjetas: [],
};

test("con ubicación guardada, primero lo más cercano", async () => {
  assert.deepEqual(await buscar({}, { ubicacion: CENTRO, cercanas: CERCANAS }), LAS_MAS_CERCANAS);
});

test("con la ubicación en la dirección de la página, también", async () => {
  assert.deepEqual(await buscar({ q: "mesa", lat: "19.0437", lng: "-98.1987" }, { cercanas: CERCANAS }), LAS_MAS_CERCANAS);
});

test("«Más recientes» y los precios se respetan con ubicación", async () => {
  assert.deepEqual(await buscar({ sort: "newest" }, { ubicacion: CENTRO }), { ...DE_LA_ZONA, orden: "created_at.desc.nullslast,id.desc" });
  assert.deepEqual(await buscar({ sort: "price_asc" }, { ubicacion: CENTRO }), { ...DE_LA_ZONA, orden: "precio.asc.nullslast,created_at.desc.nullslast,id.desc" });
});

test("sin ubicación, primero lo más nuevo, aunque el enlace pida lo más cercano", async () => {
  assert.deepEqual(await buscar({}), DE_TODO_MEXICO);
  assert.deepEqual(await buscar({ sort: "nearest" }), DE_TODO_MEXICO);
});

const DE_COMIDA = {
  tablas: { categories: [{ id: "c1", activo: true }], product_categories: [{ product_id: "pan" }, { product_id: "tacos" }, { product_id: "cafe" }] },
  // «pan» es lo más nuevo y lo más lejano; «cafe», lo más viejo y lo más cercano.
  recientes: [fila("pan", 21), fila("tacos", 20), fila("cafe", 19)],
  cercanas: [fila("cafe", 19), fila("tacos", 20), fila("pan", 21)],
};

test("dentro de una categoría, primero lo más cercano", async () => {
  const { opciones, orden, tarjetas } = await buscar({ category: "comida" }, { ...DE_COMIDA, ubicacion: CENTRO });
  assert.deepEqual(tarjetas, ["cafe", "tacos", "pan"]);
  assert.deepEqual({ opciones, orden }, { opciones: LAS_MAS_CERCANAS.opciones, orden: LAS_MAS_CERCANAS.orden });
});

/** Las mismas tres, pero una tiene «comida» como categoría secundaria. */
const conSecundaria = (secundaria: string): Caso => ({
  ...DE_COMIDA,
  ubicacion: CENTRO,
  alPedir: ({ recurso, url }) => recurso === "product_categories"
    ? { status: 200, body: DE_COMIDA.tablas.product_categories.filter(({ product_id }) => (product_id === secundaria) === url.includes("is_primary=eq.false")) }
    : undefined,
});

test("lo más cercano va primero aunque esa categoría sea su secundaria", async () => {
  const { tarjetas } = await buscar({ category: "comida" }, conSecundaria("cafe"));
  assert.deepEqual(tarjetas, ["cafe", "tacos", "pan"]);
});

test("con otro orden, primero las que la tienen como principal", async () => {
  const { tarjetas } = await buscar({ category: "comida", sort: "newest" }, conSecundaria("pan"));
  assert.deepEqual(tarjetas, ["tacos", "cafe", "pan"]);
});

test("al pasar de página sigue donde se quedó: ninguna se repite ni falta", async () => {
  const todas = Array.from({ length: 45 }, (_, i) => fila(`p${i + 1}`, 21));
  const tablas = { categories: [{ id: "c1", activo: true }], product_categories: todas.map(({ id }) => ({ product_id: id })) };
  for (const filtro of [{}, { category: "comida" }] as Record<string, string>[]) {
    const paginas: unknown[][] = [];
    for (const page of ["1", "2", "3"]) paginas.push((await buscar({ ...filtro, page }, { ubicacion: CENTRO, tablas, cercanas: todas })).tarjetas);
    assert.deepEqual(paginas.map(({ length }) => length), [20, 20, 5]);
    assert.deepEqual(paginas.flat(), todas.map(({ id }) => id));
  }
});

test("dentro de una categoría, «Más recientes» sigue por fecha", async () => {
  const { tarjetas } = await buscar({ category: "comida", sort: "newest" }, { ...DE_COMIDA, ubicacion: CENTRO });
  assert.deepEqual(tarjetas, ["pan", "tacos", "cafe"]);
});
