/**
 * Abrir una solicitud cuando la base no contesta.
 *
 * Cualquier error al leerla acababa en notFound(): con la red cortada, la
 * persona veia «no existe» una solicitud que sigue ahi (y, si era suya, creia
 * que se habia borrado). Solo «no hay tal fila» es un 404; lo demas es un
 * fallo y va al limite de error, que ofrece reintentar. Y si lo que no carga
 * son las ofertas, la solicitud se sigue viendo y se dice que las ofertas no
 * cargaron, en vez de «Ofertas (0) · Aun no hay ofertas».
 *
 * Vive fuera de la carpeta [id] a proposito: node --test lee los corchetes de
 * una ruta como un patron y se saltaria el archivo sin avisar.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { textoDe } from "../../../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso, errorNoEsUnaFila, type Fila, type RespuestaFalsa } from "../../../lib/pruebas/supabase-falso";

type Pagina = { default: (props: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, never>> }) => Promise<unknown> };
interface Elemento { type: unknown; props: Record<string, unknown> }
const esElemento = (nodo: unknown): nodo is Elemento => typeof nodo === "object" && nodo !== null && "type" in nodo && "props" in nodo;
function elementos(nodo: unknown): Elemento[] {
  if (Array.isArray(nodo)) return nodo.flatMap(elementos);
  if (!esElemento(nodo)) return [];
  return [nodo, ...elementos(nodo.props.children)];
}
const deTipo = (arbol: unknown, nombre: string) => elementos(arbol).filter((e) => (e.type as { name?: string }).name === `Vacio(${nombre})`);

class NoEncontrada extends Error {}

const ID = "30000000-0000-4000-8000-000000000020";
const SOLICITUD: Fila = {
  id: ID, buyer_id: "30000000-0000-4000-8000-000000000001", title: "Busco una silla", description: "De madera",
  budget_estimated: 500, image_url: null, status: "open", expires_at: "2099-01-01T00:00:00Z", created_at: "2026-12-20T18:00:00Z",
  profiles: { nombre: "Ana", avatar_url: null, es_vendedor: false, seller_type: null, nombre_negocio: null },
};
const OFERTA: Fila = {
  id: "o1", seller_id: "30000000-0000-4000-8000-000000000002", message_offer: "Tengo dos", price_offer: 450, linked_product_id: null,
  created_at: "2026-12-21T18:00:00Z", profiles: { nombre: "Beto", avatar_url: null, average_rating: 5, reviews_count: 2, es_vendedor: true, seller_type: null, nombre_negocio: null },
};

async function abrir(opciones: { solicitud?: RespuestaFalsa; ofertas?: RespuestaFalsa } = {}) {
  const { cliente } = crearSupabaseFalso({
    usuario: null,
    tablas: { purchase_requests: [SOLICITUD], purchase_request_categories: [], request_responses: [OFERTA] },
    errores: { ...(opciones.solicitud ? { purchase_requests: opciones.solicitud } : {}), ...(opciones.ofertas ? { request_responses: opciones.ofertas } : {}) },
  });
  const sentry = sentryEspia();
  const { default: Solicitud } = await cargarReal<Pagina>("app/(marketplace)/solicitudes/[id]/page.tsx", {
    stubs: {
      "@sentry/nextjs": sentry,
      "@/lib/supabase/server": { createClient: async () => cliente },
      "next/navigation": { notFound: () => { throw new NoEncontrada("notFound"); } },
    },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/catalogo/estado-consulta", "@/lib/solicitudes/request-navigation", "@/lib/perfil/inicial-de-nombre"] },
  });
  const pintar = () => Solicitud({ params: Promise.resolve({ id: ID }), searchParams: Promise.resolve({}) });
  return { pintar, sentry };
}

test("la solicitud se ve con sus ofertas", async () => {
  const { pintar } = await abrir();
  const arbol = await pintar();
  assert.match(textoDe(arbol), /Busco una silla/);
  assert.match(textoDe(arbol), /Ofertas \(1\)/);
  assert.equal((deTipo(arbol, "OffersList")[0]?.props.responses as unknown[]).length, 1);
  assert.equal(deTipo(arbol, "CatalogQueryState").length, 0);
});

test("una solicitud que no existe (o que ya no se puede ver) es un 404", async () => {
  const { pintar } = await abrir({ solicitud: { status: 406, body: errorNoEsUnaFila(0) } });
  await assert.rejects(pintar(), NoEncontrada);
});

test("un id que no es un id tambien es un 404", async () => {
  const { pintar } = await abrir({ solicitud: { status: 400, body: { code: "22P02", message: 'invalid input syntax for type uuid: "abc"' } } });
  await assert.rejects(pintar(), NoEncontrada);
});

test("si la base no contesta no se dice que la solicitud no existe: es un fallo que se puede reintentar", async () => {
  const { pintar } = await abrir({ solicitud: { status: 503, body: { code: "PGRST000", message: "sin conexion con la base" } } });
  await assert.rejects(pintar(), (error: unknown) => {
    assert.ok(!(error instanceof NoEncontrada), "un corte se pinto como «no existe»");
    assert.match(String((error as Error).message), /No se pudo cargar la solicitud/);
    return true;
  });
});

test("si las ofertas no cargan, la solicitud se ve y se dice que las ofertas no cargaron", async () => {
  const { pintar, sentry } = await abrir({ ofertas: { status: 503, body: { code: "PGRST000", message: "sin conexion con la base" } } });
  const arbol = await pintar();
  assert.match(textoDe(arbol), /Busco una silla/);
  const [aviso] = deTipo(arbol, "CatalogQueryState");
  assert.ok(aviso, `no hay aviso de fallo: ${textoDe(arbol)}`);
  assert.equal(aviso.props.section, "las ofertas");
  assert.doesNotMatch(textoDe(arbol), /Ofertas \(0\)/, "un fallo se conto como cero ofertas");
  assert.equal(deTipo(arbol, "OffersList").length, 0, "con la lista sin cargar no se ofrece «Sé el primero»");
  assert.equal(sentry.captureException.llamadas.length, 1, "el fallo tiene que quedar en Sentry");
});
