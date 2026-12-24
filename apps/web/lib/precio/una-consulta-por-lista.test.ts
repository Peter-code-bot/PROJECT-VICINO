/**
 * Las listas que se arman fuera de una página (el inicio, «Siguiendo», «Más productos», «Cerca de ti», el perfil, el
 * directorio de una comunidad y el mapa) también leen por qué se cobra cada precio en una sola petición, con las
 * publicaciones que van a enseñar. Las que no tienen unidad quedan como las dio la base.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal, sentryEspia } from "../pruebas/cargar-real";
import { crearSupabaseFalso, type Fila, type OpcionesSupabaseFalso } from "../pruebas/supabase-falso";

type Lista = Array<Record<string, unknown> & { id: string }>;
type Cliente = ReturnType<typeof crearSupabaseFalso>["cliente"];

const YO = "00000000-0000-4000-8000-0000000000a1";
const TIENDA = "00000000-0000-4000-8000-0000000000b1";
/** Un id por letra, con forma de uuid: el mapa y los cursores los comprueban. */
const id = (letra: string) => `00000000-0000-4000-8000-00000000000${letra}`;
const [A, B, C, D] = ["a", "b", "c", "d"].map(id) as [string, string, string, string];

const publicacion = (cual: string): Fila => ({
  id: cual, creador_id: TIENDA, titulo: cual, precio: 6000, imagen_principal: null, categoria: "inmuebles", categoria_slug: "inmuebles", slug: cual,
  precio_negociable: false, modo_precio: "precio", estatus: "disponible", created_at: "2026-12-20T12:00:00Z", ventas_count: 0, sort_order: 0,
  tipo: "servicio", tipo_entrega: "acordar", distance_meters: 300,
  profiles: { id: TIENDA, nombre: "Ana", foto: null, trust_level: "nuevo", average_rating: 0, reviews_count: 0, es_vendedor: true },
  product_categories: [{ is_primary: true, categories: { slug: "inmuebles", nombre: "Inmuebles" } }],
});

/** Una base donde `A` se cobra por mes, y ninguna otra dice nada. */
function base({ rpc, ...opciones }: Partial<OpcionesSupabaseFalso>, tieneLaFuncion = true) {
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: { id: YO }, ...opciones,
    rpc: { ...rpc, ...(tieneLaFuncion && { unidades_de_precio: () => ({ status: 200, body: [{ id: A, unidad_precio: "mes" }] }) }) },
  });
  return {
    cliente,
    pedidas: () => peticiones.filter(({ recurso }) => recurso === "rpc/unidades_de_precio").map(({ cuerpo }) => (cuerpo as { p_ids: string[] }).p_ids),
  };
}

const filas = (...ids: string[]) => ({ status: 200, body: ids.map(publicacion) });
/** «a:mes b»: las publicaciones de una lista, con la unidad de las que traen una. */
const leer = (lista: Lista) => lista.map((fila) => `${fila.id.slice(-1)}${"unidad_precio" in fila ? `:${String(fila.unidad_precio)}` : ""}`).join(" ");

const conCliente = (cliente: Cliente, stubs: Record<string, object> = {}) => ({
  "@sentry/nextjs": sentryEspia(),
  "@/lib/supabase/server": { createClient: async () => cliente },
  "@/lib/rate-limit": { enforce: async () => ({ ok: true }), getClientIp: () => "ip", paginaRateLimit: null, readHeavyRateLimit: null },
  "next/headers": { headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) },
  ...stubs,
});

type Inicio = { getHomeSession: (busqueda: object, contexto: object) => Promise<{ value: Record<string, unknown> }> };

async function inicio(cliente: Cliente, feed: string, { ubicacion = false, universidad = null }: { ubicacion?: boolean; universidad?: string | null } = {}) {
  const { getHomeSession } = await cargarReal<Inicio>("lib/home-session-data.ts", {
    stubs: conCliente(cliente, {
      "next/headers": { cookies: async () => ({ get: (nombre: string) => (ubicacion && nombre === "vicino_location" ? { value: "19.0437,-98.1987" } : undefined) }) },
      "@/lib/university-data": { getViewerUniversity: async () => universidad, getUniversitySellerIds: async () => [TIENDA] },
    }),
  });
  return (await getHomeSession({ feed }, { supabase: cliente, user: { id: YO } })).value;
}

test("el inicio: una petición para «Recientes», las categorías, «Cerca de ti» y el campus", async () => {
  const { cliente, pedidas } = base({
    tablas: { profiles: [{ es_vendedor: false }] },
    rpc: {
      search_nearby_products_v4: (cuerpo) => {
        const { restrict_seller_mode: campus, sort_by_distance: cerca } = cuerpo as { restrict_seller_mode?: boolean; sort_by_distance?: boolean };
        return campus ? filas(A, D) : cerca ? filas(C, A) : filas(A, B);
      },
    },
  });
  const valor = await inicio(cliente, "parati", { ubicacion: true, universidad: "BUAP" });
  assert.deepEqual(pedidas(), [[A, B, C, D]]);
  const deCategoria = (nombre: string) => (valor[nombre] as Array<[string, Lista]>).map(([, lista]) => leer(lista));
  assert.deepEqual(
    [leer(valor.all as Lista), deCategoria("categoryCarousels"), leer((valor.cercaDeTiResultado as { products: Lista }).products), leer(valor.universityProducts as Lista), deCategoria("universityCarousels")],
    ["a:mes b", ["a:mes b"], "c a:mes", "a:mes d", ["a:mes d"]],
  );
});

test("«Siguiendo»: una petición para las publicaciones de las tiendas que sigue", async () => {
  const { cliente, pedidas } = base({
    tablas: { store_follows: [{ store_id: TIENDA, profiles: { id: TIENDA, nombre: "Ana", foto: null, es_vendedor: true } }], products_services: [publicacion(A), publicacion(B)] },
  });
  const { followingPosts } = await inicio(cliente, "following");
  assert.deepEqual([pedidas(), leer(followingPosts as Lista)], [[[A, B]], "a:mes b"]);
});

test("el inicio sin publicaciones no pregunta nada, y con una base que no las guarda sale igual", async () => {
  const vacio = base({ tablas: { profiles: [{ es_vendedor: false }] } });
  await inicio(vacio.cliente, "parati");
  await inicio(vacio.cliente, "following");
  assert.deepEqual(vacio.pedidas(), []);
  const deAntes = base({ tablas: { profiles: [{ es_vendedor: false }], products_services: [publicacion(A), publicacion(B)] } }, false);
  const { all, feedRpcFailed } = await inicio(deAntes.cliente, "parati");
  assert.deepEqual([leer(all as Lista), feedRpcFailed], ["a b", false]);
});

test("«Más productos»: una petición por página que se pide", async () => {
  const { cliente, pedidas } = base({ tablas: { products_services: [publicacion(A), publicacion(B)] }, rpc: { search_nearby_products_v4: () => filas(B, A) } });
  const { getMoreFeedProducts } = await cargarReal<{ getMoreFeedProducts: (...partes: unknown[]) => Promise<{ items: Lista; error?: string }> }>("app/(marketplace)/actions.ts", { stubs: conCliente(cliente) });
  const desde = `2026-12-21T12:00:00Z|${C}`;
  assert.equal(leer((await getMoreFeedProducts(desde)).items), "a:mes b");
  assert.equal(leer((await getMoreFeedProducts(desde, 30, 19.0437, -98.1987)).items), "b a:mes");
  assert.deepEqual(pedidas(), [[A, B], [B, A]]);
});

test("«Cerca de ti» desde el teléfono: una petición con las que devuelve", async () => {
  let cuales = [A, B];
  const { cliente, pedidas } = base({ rpc: { search_nearby_products_v4: () => filas(...cuales) } });
  const { getNearbyProducts } = await cargarReal<{ getNearbyProducts: (donde: object) => Promise<{ products: Lista; error?: string }> }>("lib/geo/actions.ts", { stubs: conCliente(cliente) });
  assert.equal(leer((await getNearbyProducts({ lat: 19.0437, lng: -98.1987 })).products), "a:mes b");
  cuales = [];
  assert.deepEqual(await getNearbyProducts({ lat: 19.0437, lng: -98.1987 }), { products: [] });
  assert.deepEqual(pedidas(), [[A, B]]);
});

test("el perfil propio: una petición, también en una base sin el orden de la cuadrícula", async () => {
  for (const sinOrden of [false, true]) {
    const { cliente, pedidas } = base({
      tablas: { products_services: [publicacion(A), publicacion(B)] },
      errores: { products_services: (url) => (sinOrden && url.searchParams.get("select")?.includes("sort_order") ? { status: 400, body: { code: "42703", message: "column products_services.sort_order does not exist" } } : undefined) },
    });
    const { getProfileSession } = await cargarReal<{ getProfileSession: (parte: string, contexto: object) => Promise<{ value: Lista }> }>("lib/profile-session-data.ts", { stubs: conCliente(cliente) });
    const { value } = await getProfileSession("products", { supabase: cliente, user: { id: YO } });
    assert.deepEqual([leer(value), pedidas()], ["a:mes b", [[A, B]]]);
  }
});

test("el directorio de una comunidad: una petición para la vista previa de todos los comercios", async () => {
  type Directorio = { leerPaginaDirectorio: (cliente: Cliente, comunidad: string, despues: null) => Promise<{ data: { comercios: Array<{ productos: Array<{ id: string; unidadPrecio: unknown }> }> } }> };
  const OTRA = "00000000-0000-4000-8000-0000000000b2";
  const comercio = (user_id: string) => ({ user_id, nombre: "Ana", nombre_orden: "ana", foto: null, categoria_negocio: null, trust_level: "nuevo" });
  let productos: Fila[] = [publicacion(A), publicacion(B), { ...publicacion(C), creador_id: OTRA }];
  const { cliente, pedidas } = base({
    rpc: { comercios_de_comunidad: () => ({ status: 200, body: [comercio(TIENDA), comercio(OTRA)] }), productos_de_comercios: () => ({ status: 200, body: productos }) },
  });
  const { leerPaginaDirectorio } = await cargarReal<Directorio>("lib/comunidades/leer-directorio.ts", { stubs: conCliente(cliente) });
  const { comercios } = (await leerPaginaDirectorio(cliente, id("e"), null)).data;
  assert.deepEqual(comercios.map((uno) => uno.productos.map((p) => [p.id, p.unidadPrecio])), [[[A, "mes"], [B, null]], [[C, null]]]);
  productos = [];
  await leerPaginaDirectorio(cliente, id("e"), null);
  assert.deepEqual(pedidas(), [[A, B, C]]);
});

test("el mapa: una petición para la lista de la zona, con la cuenta de quien mira, y llega al teléfono", async () => {
  type Mapa = { requestCoverage: (consulta: object, corte: AbortSignal) => Promise<{ listings: Lista }> };
  const RUTA = "app/api/publications/map/coverage/route.ts";
  let cuales = [A, B];
  const zona = () => ({
    query_key: "a".repeat(32), projection_version: 2, as_of: "2026-12-20T12:00:00Z", revision: "b".repeat(32), features: [], cells: [],
    listings: cuales.map((cual) => ({ ...publicacion(cual), vendedor_nombre: "Ana", cell_id: "cell:1:-98206:19041", seller_listing_count: 1 })),
    total: cuales.length, seller_total: 1, list_total: cuales.length, list_seller_total: 1, next_cursor: null, next_cell_cursor: null, complete: true,
  });
  const servicio = crearSupabaseFalso({ usuario: null, rpc: { search_map_publications_v5: () => ({ status: 200, body: zona() }) } });
  const abrir = async (cliente: Cliente) => {
    const { POST } = await cargarReal<{ POST: (peticion: Request) => Promise<Response> }>(RUTA, {
      stubs: conCliente(cliente, { "@/lib/supabase/admin": { createAdminClient: () => servicio.cliente } }),
    });
    const { requestCoverage } = await cargarReal<Mapa>("lib/geo/coverage-client.ts", {
      globales: { fetch: (_url: string, init: RequestInit) => POST(new Request("https://vicinomarket.com/api/publications/map/coverage", init)) },
    });
    const consulta = { action: "overview", query: { bounds: { west: -98.3, south: 18.95, east: -98.1, north: 19.15 } }, coverage_center: null };
    return leer((await requestCoverage(consulta, new AbortController().signal)).listings);
  };
  const { cliente, pedidas } = base({});
  assert.equal(await abrir(cliente), "a:mes b");
  assert.equal(await abrir(base({}, false).cliente), "a b", "con una base que todavía no las guarda");
  cuales = [];
  assert.equal(await abrir(cliente), "");
  assert.deepEqual(pedidas(), [[A, B]]);
});
