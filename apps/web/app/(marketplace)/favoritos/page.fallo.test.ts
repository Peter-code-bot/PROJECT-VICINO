/**
 * Si la lista de favoritos no carga (se corto la red, la base no contesta), la
 * pantalla decia «Sin favoritos — Guarda productos que te interesen»: a quien
 * tenia veinte guardados le parecia que los habia perdido. Un fallo se dice
 * como fallo, con su boton de reintentar; «Sin favoritos» queda para quien de
 * verdad no tiene ninguno.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { textoDe } from "../../../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso, type Fila, type RespuestaFalsa } from "../../../lib/pruebas/supabase-falso";

type Pagina = { default: () => Promise<unknown> };
interface Elemento { type: unknown; props: Record<string, unknown> }
const esElemento = (nodo: unknown): nodo is Elemento => typeof nodo === "object" && nodo !== null && "type" in nodo && "props" in nodo;
function elementos(nodo: unknown): Elemento[] {
  if (Array.isArray(nodo)) return nodo.flatMap(elementos);
  if (!esElemento(nodo)) return [];
  return [nodo, ...elementos(nodo.props.children)];
}
const deTipo = (arbol: unknown, nombre: string) => elementos(arbol).filter((e) => (e.type as { name?: string }).name === `Vacio(${nombre})`);

const ANA = "30000000-0000-4000-8000-000000000001";
const guardado = (n: number): Fila => ({
  id: `f${n}`, producto_id: `p${n}`,
  products_services: {
    id: `p${n}`, titulo: `Pozol ${n}`, precio: 40, imagen_principal: null, categoria: "comida", slug: `pozol-${n}`,
    precio_negociable: false, modo_precio: null, estatus: "disponible", is_hidden: false,
    profiles: { nombre: "Beto", trust_level: "nuevo", average_rating: 0, reviews_count: 0, es_vendedor: true, seller_type: null, nombre_negocio: null },
    product_categories: [],
  },
});

async function abrir(opciones: { favoritos?: Fila[]; fallo?: RespuestaFalsa }) {
  const { cliente } = crearSupabaseFalso({
    usuario: { id: ANA },
    tablas: { favorites: opciones.favoritos ?? [] },
    errores: opciones.fallo ? { favorites: opciones.fallo } : undefined,
  });
  const sentry = sentryEspia();
  const { default: Favoritos } = await cargarReal<Pagina>("app/(marketplace)/favoritos/page.tsx", {
    stubs: {
      "@sentry/nextjs": sentry,
      "@/lib/supabase/server": { createClient: async () => cliente },
      "next/navigation": { redirect: (destino: string) => { throw new Error(`redirige a ${destino}`); } },
    },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/catalogo/estado-consulta", "@/lib/precio/leer-unidades", "./clasificar-favorito", "./que-era-lo-guardado"] },
  });
  return { arbol: await Favoritos(), sentry };
}

test("si los favoritos no cargan se dice que no cargaron, no «Sin favoritos»", async () => {
  const { arbol, sentry } = await abrir({ fallo: { status: 503, body: { code: "PGRST000", message: "sin conexion con la base" } } });
  const [aviso] = deTipo(arbol, "CatalogQueryState");
  assert.ok(aviso, `no hay aviso de fallo: ${textoDe(arbol)}`);
  assert.deepEqual([aviso.props.section, (aviso.props.failure as { kind: string }).kind], ["tus favoritos", "failure"]);
  assert.doesNotMatch(textoDe(arbol), /Sin favoritos|Guarda productos/);
  assert.equal(sentry.captureException.llamadas.length, 1, "el fallo tiene que quedar en Sentry");
});

test("quien no tiene favoritos sigue viendo «Sin favoritos»", async () => {
  const { arbol, sentry } = await abrir({ favoritos: [] });
  assert.match(textoDe(arbol), /Sin favoritos/);
  assert.equal(deTipo(arbol, "CatalogQueryState").length, 0);
  assert.equal(sentry.captureException.llamadas.length, 0);
});

test("con favoritos se pintan sus tarjetas, sin avisos", async () => {
  const { arbol } = await abrir({ favoritos: [guardado(1), guardado(2)] });
  assert.equal(deTipo(arbol, "ProductCard").length, 2);
  assert.equal(deTipo(arbol, "CatalogQueryState").length, 0);
  assert.doesNotMatch(textoDe(arbol), /Sin favoritos/);
});
