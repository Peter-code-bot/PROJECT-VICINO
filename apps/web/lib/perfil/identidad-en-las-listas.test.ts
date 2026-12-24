/**
 * Toda lista de publicaciones dice qué cuentas tienen la identidad aprobada.
 *
 * La búsqueda por zona no lo trae: se lee aparte, y si esa lectura falla las publicaciones
 * salen igual, sin el sello. Corren los cargadores reales con supabase-js de verdad.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarPorProp, cargarReal, sentryEspia } from "../pruebas/cargar-real";
import { crearSupabaseFalso, type Fila } from "../pruebas/supabase-falso";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const FECHA = "2026-12-20T12:00:00Z";
/** Las publicaciones pares son de una cuenta con la identidad aprobada. */
const esVerificada = (publicacion: string) => Number(publicacion.slice(-12)) % 2 === 0;

/** Como la búsqueda por zona: el perfil no dice quién es ni si tiene la identidad aprobada. */
const deLaZona = (n: number): Fila => ({
  id: id(n), titulo: `p${n}`, precio: 10, imagen_principal: null, categoria: "comida", slug: `p${n}`, precio_negociable: false, modo_precio: "precio",
  created_at: FECHA, ventas_count: 0, tipo: "producto", tipo_entrega: "recoger", distance_meters: 300,
  profiles: { nombre: "Ana", trust_level: "nuevo", average_rating: 0, reviews_count: 0 }, product_categories: [],
});
const CAIDA = { status: 500, body: { code: "XX000", message: "caída", details: null, hint: null } };

function base({ cuantas = 4, caida = false }: { cuantas?: number; caida?: boolean } = {}) {
  const filas = Array.from({ length: cuantas }, (_, i) => deLaZona(i + 1));
  const sentry = sentryEspia();
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: null,
    tablas: {
      products_services: (url) => (url.searchParams.get("id") ?? "").replace(/^in\.\(|\)$/g, "").split(",").filter(Boolean)
        .map((publicacion) => ({ id: publicacion, creador_id: "v1", profiles: { is_verified: esVerificada(publicacion) } })),
      categories: [{ id: "c1", activo: true }],
    },
    errores: caida ? { products_services: CAIDA } : undefined,
    rpc: { search_nearby_products_v4: (cuerpo) => ({ status: 200, body: filas.slice(0, (cuerpo as { result_limit?: number }).result_limit ?? 500) }) },
  });
  const cookies = async () => ({ get: (nombre: string) => (nombre === "vicino_location" ? { value: "19.0437,-98.1987" } : undefined) });
  const stubs = {
    "@sentry/nextjs": sentry,
    "next/headers": { headers: async () => new Headers(), cookies },
    "@/lib/supabase/server": { createClient: async () => cliente },
    "@/lib/rate-limit": { enforce: async () => ({ ok: true }), getClientIp: () => "ip", readHeavyRateLimit: {}, paginaRateLimit: {} },
    "@/lib/session-auth": { usuarioOInvitado: async () => null },
    "@/lib/university-data": { getViewerUniversity: async () => "BUAP", getUniversitySellerIds: async () => ["v1"] },
  };
  return { cliente, peticiones, sentry, stubs };
}

type ConPerfil = { id: string; profiles: { is_verified?: boolean } };
type Cercana = { id: string; vendedor_verificado?: boolean };
const conSello = (filas: ConPerfil[]) => filas.filter(({ profiles }) => profiles.is_verified === true).map((fila) => fila.id);
const pares = (hasta: number) => Array.from({ length: Math.floor(hasta / 2) }, (_, i) => id((i + 1) * 2));

/** Cada lista que sale de la búsqueda por zona: los ids que llevan el sello. */
const LISTAS: Record<string, (b: ReturnType<typeof base>) => Promise<{ todas: number; conSello: string[] }>> = {
  "«Recientes» y las filas de Inicio": async ({ cliente, stubs }) => {
    const { getHomeSession } = await cargarReal<{ getHomeSession: (b: object, c: object) => Promise<{ value: { all: ConPerfil[]; categoryCarousels: [string, ConPerfil[]][] } }> }>("lib/home-session-data.ts", { stubs });
    const { all, categoryCarousels } = (await getHomeSession({}, { supabase: cliente, user: null })).value;
    assert.deepEqual(conSello(categoryCarousels.flatMap(([, filas]) => filas)).toSorted(), conSello(all).toSorted());
    return { todas: all.length, conSello: conSello(all) };
  },
  "el campus": async ({ cliente, stubs }) => {
    const { getHomeSession } = await cargarReal<{ getHomeSession: (b: object, c: object) => Promise<{ value: { universityProducts: ConPerfil[] } }> }>("lib/home-session-data.ts", { stubs });
    const { universityProducts } = (await getHomeSession({}, { supabase: cliente, user: { id: "yo" } })).value;
    return { todas: universityProducts.length, conSello: conSello(universityProducts) };
  },
  "«Cerca de ti» al abrir": async ({ cliente, stubs }) => {
    const { getHomeSession } = await cargarReal<{ getHomeSession: (b: object, c: object) => Promise<{ value: { cercaDeTiResultado: { products: Cercana[] } } }> }>("lib/home-session-data.ts", { stubs });
    const { products } = (await getHomeSession({}, { supabase: cliente, user: null })).value.cercaDeTiResultado;
    return { todas: products.length, conSello: products.filter((p) => p.vendedor_verificado).map((p) => p.id) };
  },
  "«Cerca de ti» al mover la zona": async ({ stubs }) => {
    const { getNearbyProducts } = await cargarReal<{ getNearbyProducts: (p: object) => Promise<{ products: Cercana[] }> }>("lib/geo/actions.ts", { stubs });
    const { products } = await getNearbyProducts({ lat: 19.0437, lng: -98.1987, limit: 20 });
    return { todas: products.length, conSello: products.filter((p) => p.vendedor_verificado).map((p) => p.id) };
  },
  "«Más productos»": async ({ stubs }) => {
    const { getMoreFeedProducts } = await cargarReal<{ getMoreFeedProducts: (c: string, n: number, lat: number, lng: number) => Promise<{ items: ConPerfil[] }> }>("app/(marketplace)/actions.ts", { stubs });
    const { items } = await getMoreFeedProducts(`${FECHA}|${id(999)}`, 30, 19.0437, -98.1987);
    return { todas: items.length, conSello: conSello(items) };
  },
  "Buscar": async ({ stubs }) => {
    const { default: Buscar } = await cargarReal<{ default: (p: object) => Promise<unknown> }>("app/(marketplace)/buscar/page.tsx", {
      stubs, aislarEntrada: { reales: ["@vicino/shared", "@/lib/catalogo/buscar-publicaciones", "@/lib/geo/radius", "@/lib/geo/location-storage", "@/lib/geo/orden-por-cercania", "@/lib/catalogo/estado-consulta", "@/lib/precio/leer-unidades", "@/lib/university", "@/lib/perfil/cuentas-de-publicaciones"] },
    });
    const tarjetas = buscarPorProp(await Buscar({ searchParams: Promise.resolve({}) }), "metricSurface", "buscar");
    return { todas: tarjetas.length, conSello: tarjetas.filter((t) => (t.vendedor as { is_verified?: boolean }).is_verified === true).map((t) => String(t.id)) };
  },
};

for (const [donde, leer] of Object.entries(LISTAS)) {
  test(`${donde}: el sello sale en las publicaciones de cuentas con la identidad aprobada, y solo en esas`, async () => {
    const b = base();
    assert.deepEqual(await leer(b), { todas: 4, conSello: pares(4) });
    assert.equal(b.sentry.captureException.llamadas.length, 0);
  });

  test(`${donde}: si no se pudo saber quién la tiene, las publicaciones salen igual, sin sello, y queda avisado`, async () => {
    const b = base({ caida: true });
    assert.deepEqual(await leer(b), { todas: 4, conSello: [] });
    const [aviso] = b.sentry.captureException.llamadas;
    assert.deepEqual(aviso?.[1], { tags: { action: "cuentas_de_publicaciones" } });
  });
}

test("se pregunta de cien en cien, y nada si no hay publicaciones", async () => {
  const { leerCuentas } = await cargarReal<{ leerCuentas: (cliente: unknown, ids: string[]) => Promise<Map<string, { verificada: boolean }>> }>(
    "lib/perfil/cuentas-de-publicaciones.ts", { stubs: { "@sentry/nextjs": sentryEspia() } });
  const { cliente, peticiones } = base();
  assert.equal((await leerCuentas(cliente, [])).size, 0);
  assert.equal(peticiones.length, 0);

  const ids = Array.from({ length: 250 }, (_, i) => id(i + 1));
  const cuentas = await leerCuentas(cliente, [...ids, ...ids]);
  assert.deepEqual([...cuentas.keys()].toSorted(), ids);
  assert.deepEqual(peticiones.map(({ url }) => new URL(url).searchParams.get("id")?.split(",").length), [100, 100, 50]);
  assert.deepEqual([...cuentas].filter(([, { verificada }]) => verificada).map(([clave]) => clave).toSorted(), pares(250));
});
