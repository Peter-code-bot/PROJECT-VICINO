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
 * Quien no publico la solicitud solo recibe su propia oferta: cuantas hay lo
 * dice la base en otra consulta, y si esa falla el titulo se queda sin numero.
 *
 * Vive fuera de la carpeta [id] a proposito: node --test lee los corchetes de
 * una ruta como un patron y se saltaria el archivo sin avisar.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { textoDe } from "../../../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso, errorNoEsUnaFila, type Fila, type RespuestaFalsa } from "../../../lib/pruebas/supabase-falso";
import { visitaQueCabe } from "../../../lib/pruebas/visita-que-cabe";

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
const DUENA = "30000000-0000-4000-8000-000000000001";
const SOLICITUD: Fila = {
  id: ID, buyer_id: DUENA, title: "Busco una silla", description: "De madera",
  budget_estimated: 500, image_url: null, status: "open", expires_at: "2099-01-01T00:00:00Z", created_at: "2026-12-20T18:00:00Z",
  profiles: { nombre: "Ana", avatar_url: null, es_vendedor: false, seller_type: null, nombre_negocio: null },
};
const OFERTA: Fila = {
  id: "o1", seller_id: "30000000-0000-4000-8000-000000000002", message_offer: "Tengo dos", price_offer: 450, linked_product_id: null,
  created_at: "2026-12-21T18:00:00Z", profiles: { nombre: "Beto", avatar_url: null, average_rating: 5, reviews_count: 2, es_vendedor: true, seller_type: null, nombre_negocio: null },
};

async function abrir(opciones: { solicitud?: RespuestaFalsa; categorias?: RespuestaFalsa; ofertas?: RespuestaFalsa; quien?: string; lee?: Fila[]; conteo?: RespuestaFalsa } = {}) {
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: opciones.quien ? { id: opciones.quien } : null,
    tablas: { purchase_requests: [SOLICITUD], purchase_request_categories: [], request_responses: opciones.lee ?? [OFERTA] },
    rpc: { contar_ofertas: () => opciones.conteo ?? { status: 200, body: 1 } },
    errores: { ...(opciones.solicitud ? { purchase_requests: opciones.solicitud } : {}), ...(opciones.categorias ? { purchase_request_categories: opciones.categorias } : {}), ...(opciones.ofertas ? { request_responses: opciones.ofertas } : {}) },
  });
  const sentry = sentryEspia();
  const { default: Solicitud } = await cargarReal<Pagina>("app/(marketplace)/solicitudes/[id]/page.tsx", {
    stubs: {
      ...visitaQueCabe,
      "@sentry/nextjs": sentry,
      "@/lib/supabase/server": { createClient: async () => cliente },
      "next/navigation": { notFound: () => { throw new NoEncontrada("notFound"); } },
    },
    aislarEntrada: { reales: ["react", "@vicino/shared", "@/lib/catalogo/estado-consulta", "@/lib/solicitudes/mis-solicitudes", "@/lib/solicitudes/request-navigation", "@/lib/perfil/inicial-de-nombre"] },
  });
  const pintar = () => Solicitud({ params: Promise.resolve({ id: ID }), searchParams: Promise.resolve({}) });
  return { pintar, sentry, peticiones };
}

test("la solicitud se ve con sus ofertas", async () => {
  const { pintar } = await abrir({ quien: DUENA });
  const arbol = await pintar();
  assert.match(textoDe(arbol), /Busco una silla/);
  assert.match(textoDe(arbol), /Ofertas \(1\)/);
  assert.equal((deTipo(arbol, "OffersList")[0]?.props.responses as unknown[]).length, 1);
  assert.equal(deTipo(arbol, "CatalogQueryState").length, 0);
});

test("a quien no la publicó le dice cuántas ofertas hay, aunque no pueda leer ninguna", async () => {
  const { pintar, peticiones } = await abrir({ quien: "30000000-0000-4000-8000-000000000003", lee: [], conteo: { status: 200, body: 3 } });
  const arbol = await pintar();
  assert.match(textoDe(arbol), /Ofertas \(3\)/);
  const [lista] = deTipo(arbol, "OffersList");
  assert.deepEqual([lista?.props.responses, lista?.props.total, lista?.props.isOwner], [[], 3, false]);
  assert.deepEqual(peticiones.filter(({ recurso }) => recurso === "rpc/contar_ofertas").map(({ cuerpo }) => cuerpo), [{ p_solicitud: ID }]);
});

test("a quien la publicó, el número de su lista", async () => {
  const { pintar } = await abrir({ quien: DUENA, conteo: { status: 200, body: 5 } });
  const arbol = await pintar();
  assert.match(textoDe(arbol), /Ofertas \(1\)/);
  assert.equal(deTipo(arbol, "OffersList")[0]?.props.total, 1);
});

test("a quien ofertó, la suya y no las de otros", async () => {
  const suya = { ...OFERTA, id: "o2", seller_id: "30000000-0000-4000-8000-000000000003" };
  const { pintar } = await abrir({ quien: suya.seller_id, lee: [OFERTA, suya], conteo: { status: 200, body: 2 } });
  const [lista] = deTipo(await pintar(), "OffersList");
  assert.deepEqual([(lista?.props.responses as Fila[]).map(({ id }) => id), lista?.props.total], [["o2"], 2]);
});

test("si no se pudieron contar, no dice que no hay ninguna", async () => {
  const { pintar, sentry } = await abrir({ lee: [], conteo: { status: 503, body: { code: "PGRST000", message: "sin conexion con la base" } } });
  const arbol = await pintar();
  assert.match(textoDe(arbol), /Ofertas/);
  assert.doesNotMatch(textoDe(arbol), /Ofertas \(/);
  assert.equal(deTipo(arbol, "OffersList")[0]?.props.total, null);
  assert.equal(sentry.captureException.llamadas.length, 1, "el fallo tiene que quedar en Sentry");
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

test("si no llegan sus categorias no se pinta como si no tuviera: quien la publico la volveria a pedir sin ellas", async () => {
  const { pintar } = await abrir({ quien: DUENA, categorias: { status: 503, body: { code: "PGRST000", message: "sin conexion con la base" } } });
  await assert.rejects(pintar(), /No se pudo cargar la solicitud/);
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
