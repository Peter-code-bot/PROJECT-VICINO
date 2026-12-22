/**
 * «Oportunidades de venta»: quien vende ve primero lo que piden en su zona de las categorías que ya vende.
 * Sale de la misma lista que ya ve cualquiera, sin las propias ni las que ya tienen su oferta. A quien no
 * vende no se le enseña nada, y un fallo no se confunde con «no hay».
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal, espia } from "../lib/pruebas/cargar-real";
import { pintorDeCliente } from "../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso, type Fila, type Peticion, type RespuestaFalsa } from "../lib/pruebas/supabase-falso";

type Gancho = typeof import("./use-oportunidades");

const YO = "00000000-0000-4000-8000-0000000000a1";
const OTRA = "00000000-0000-4000-8000-0000000000b1";
const ZONA = { lat: 19.04, lng: -98.2, radius: 5000, cacheScope: "zona" };
const FALLO: RespuestaFalsa = { status: 500, body: { code: "57014", message: "sintético", details: null, hint: null } };

const solicitud = (n: number, slugs: string[], buyer_id = OTRA): Fila => ({
  id: `s${n}`, buyer_id, title: `Solicitud ${n}`, created_at: new Date(Date.UTC(2026, 11, 22) - n * 60_000).toISOString(),
  categories: slugs.map((slug) => ({ slug, nombre: slug })), buyer_profile: { nombre: "Ana" }, distance_meters: 300, response_count: 0,
});
const publicada = (...slugs: string[]): Fila => ({ product_categories: slugs.map((slug) => ({ categories: { slug } })) });

interface Caso {
  publicadas?: Fila[]; solicitudes?: Fila[]; conOferta?: string[]; guardadas?: unknown;
  errores?: Record<string, RespuestaFalsa>; rpc?: RespuestaFalsa;
}
async function abrir({ publicadas = [publicada("ropa")], solicitudes = [], conOferta = [], guardadas = null, errores, rpc }: Caso) {
  const reportarError = espia<[unknown, object]>();
  const guardado: unknown[] = [];
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: { id: YO }, errores,
    tablas: { products_services: publicadas, request_responses: conOferta.map((request_id) => ({ request_id })) },
    rpc: {
      // Como la base: lo que sigue del cursor, hasta el tope pedido.
      feed_nearby_requests_v2: (cuerpo) => {
        const { cursor_id, result_limit } = cuerpo as { cursor_id?: string; result_limit: number };
        const inicio = cursor_id ? solicitudes.findIndex(({ id }) => id === cursor_id) + 1 : 0;
        return rpc ?? { status: 200, body: solicitudes.slice(inicio, inicio + result_limit) };
      },
    },
  });
  const pintor = pintorDeCliente();
  const efectos: (() => void)[] = [];
  const { useOportunidades } = await cargarReal<Gancho>("hooks/use-oportunidades.ts", {
    stubs: {
      react: { ...pintor.react, useCallback: (fn: unknown) => fn, useEffect: (efecto: () => void) => { efectos.push(efecto); } },
      "@/lib/observability/reportar": { reportarError },
      "@/components/layout/session-data-provider": { useSessionUI: () => [guardadas, (valor: unknown) => guardado.push(valor)] },
      "@/lib/supabase/client": { createClient: () => cliente },
      "./use-request-page": { useRefreshSignal: () => {} },
    },
  });
  const vista = pintor.montar(() => useOportunidades(ZONA, YO), {});
  vista.arbol();
  efectos.splice(0).forEach((efecto) => efecto());
  for (let i = 0; i < 60; i++) await new Promise((listo) => setImmediate(listo));
  const { requests, error } = vista.arbol() as unknown as ReturnType<Gancho["useOportunidades"]>;
  const pedidas = (recurso: string) => peticiones.filter((peticion: Peticion) => peticion.recurso === recurso);
  return { ids: requests?.map(({ id }) => id) ?? null, error, guardado, reportes: reportarError.llamadas.length, pedidas };
}

test("salen las de sus categorías, la más nueva primero, sin las propias ni las ya ofertadas", async () => {
  const { ids, error, guardado, pedidas } = await abrir({
    publicadas: [publicada("ropa", "zapatos"), publicada("ropa")],
    solicitudes: [solicitud(1, ["ropa"]), solicitud(2, ["comida"]), solicitud(3, ["ropa"], YO), solicitud(4, ["comida", "zapatos"]), solicitud(5, ["ropa"])],
    conOferta: ["s5"],
  });
  assert.deepEqual([ids, error], [["s1", "s4"], false]);
  assert.equal(guardado.length, 1, "al volver a Solicitudes sale sin esperar");
  // Solo lo publicado por esta cuenta y no lo borrado, y solo sus propias ofertas.
  const publicadas = new URL(pedidas("products_services")[0]!.url).searchParams;
  assert.deepEqual([publicadas.get("creador_id"), publicadas.get("estatus")], [`eq.${YO}`, "in.(disponible,pausado,agotado)"]);
  const ofertas = new URL(pedidas("request_responses")[0]!.url).searchParams;
  assert.deepEqual([ofertas.get("seller_id"), ofertas.get("request_id")], [`eq.${YO}`, "in.(s1,s4,s5)"]);
  // La misma zona de la pantalla.
  assert.deepEqual(pedidas("rpc/feed_nearby_requests_v2").map(({ cuerpo }) => {
    const { user_lat, user_lng, radius_meters } = cuerpo as Record<string, number>;
    return [user_lat, user_lng, radius_meters];
  }), [[19.04, -98.2, 5000]]);
});

test("a quien no vende no se le pide ni se le enseña nada", async () => {
  const { ids, error, pedidas } = await abrir({ publicadas: [], solicitudes: [solicitud(1, ["ropa"])] });
  assert.deepEqual([ids, error, pedidas("rpc/feed_nearby_requests_v2").length], [[], false, 0]);
});

test("busca más atrás si las nuevas son de otra cosa, con un tope", async () => {
  const deOtra = (cuantas: number, desde: number) => Array.from({ length: cuantas }, (_, i) => solicitud(desde + i, ["comida"]));
  const lejos = await abrir({ solicitudes: [...deOtra(60, 1), solicitud(61, ["ropa"])] });
  assert.deepEqual([lejos.ids, lejos.pedidas("rpc/feed_nearby_requests_v2").length], [["s61"], 2]);
  const muchas = await abrir({ solicitudes: deOtra(500, 1) });
  assert.deepEqual([muchas.ids, muchas.pedidas("rpc/feed_nearby_requests_v2").length], [[], 4]);
  const llena = await abrir({ solicitudes: Array.from({ length: 40 }, (_, i) => solicitud(i + 1, ["ropa"])) });
  assert.equal(llena.ids?.length, 12);
});

test("si fallan las solicitudes, quien vende lo sabe y se reporta", async () => {
  const { ids, error, reportes } = await abrir({ rpc: FALLO });
  assert.deepEqual([ids, error, reportes], [null, true, 1]);
});

test("si no se sabe si vende, no sale un fallo que no le toca, y se reporta", async () => {
  const { ids, error, reportes } = await abrir({ errores: { products_services: FALLO } });
  assert.deepEqual([ids, error, reportes], [null, false, 1]);
});

test("lo que ya se veía se queda si la vuelta falla", async () => {
  const { ids } = await abrir({ guardadas: [{ id: "s9" }], rpc: FALLO });
  assert.deepEqual(ids, ["s9"]);
});
