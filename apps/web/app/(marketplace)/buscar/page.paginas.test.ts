/**
 * Lo que acompaña a las publicaciones en el buscador: arriba, los vendedores que coinciden,
 * y cuando no sale ninguna, dónde se buscó y qué más puede hacer quien busca.
 *
 * Corre la página real con supabase-js de verdad. Las publicaciones de cada página las prueban
 * page.orden.test.ts y page.por-paginas.test.ts.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, buscarPorProp, cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type Fila } from "../../../lib/pruebas/supabase-falso";

/** Lo que se enseña cuando no salió nada: aquí solo importa qué recibe; lo que pinta está en sin-resultados.test.ts. */
const SinResultados = () => null;

type Pagina = { default: (props: { searchParams: Promise<Record<string, string>> }) => Promise<unknown> };

const REALES = ["@vicino/shared", "@/lib/catalogo/buscar-publicaciones", "@/lib/geo/radius", "@/lib/geo/location-storage", "@/lib/geo/punto-en-direccion", "@/lib/geo/orden-por-cercania", "@/lib/catalogo/estado-consulta", "@/lib/university", "@/lib/precio/leer-unidades"];

const vendedor = (id: string): Fila => ({
  id, nombre: id, avatar_url: null, trust_level: "nuevo", average_rating: 0, reviews_count: 0, es_vendedor: true, seller_type: null, nombre_negocio: null,
});

/** Abre el buscador con una base donde no cumple ninguna publicación. */
async function buscar(params: Record<string, string>, { profiles = [], conUbicacion = false }: { profiles?: Fila[]; conUbicacion?: boolean } = {}) {
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: null,
    tablas: { profiles, categories: [{ activo: true }] },
    rpc: { buscar_publicaciones: () => ({ status: 200, body: [{ total: 0, ids: [] }] }) },
  });
  const { default: Buscar } = await cargarReal<Pagina>("app/(marketplace)/buscar/page.tsx", {
    stubs: {
      "@sentry/nextjs": sentryEspia(),
      "next/headers": { cookies: async () => ({ get: (n: string) => (conUbicacion && n === "vicino_location" ? { value: "19.0437,-98.1987" } : undefined) }) },
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/lib/session-auth": { usuarioOInvitado: async () => null },
      "@/components/buscar/sin-resultados": { SinResultados },
      "@/lib/university-data": { getViewerUniversity: async () => null, getUniversitySellerIds: async () => [] },
    },
    aislarEntrada: { reales: REALES },
  });
  const pantalla = await Buscar({ searchParams: Promise.resolve(params) });
  const deVendedores = peticiones.find((p) => p.recurso === "profiles");
  return {
    ordenDeVendedores: deVendedores && new URL(deVendedores.url).searchParams.get("order"),
    vendedores: buscarPorProp(pantalla, "size", "md").map(({ name }) => name),
    vacio: buscarElementos(pantalla, SinResultados)[0]?.props,
  };
}

test("los vendedores que coinciden: arriba se enseñan cuatro, y siempre en el mismo orden, primero quien vende", async () => {
  const ids = ["ana-1", "ana-2", "ana-3", "ana-4", "ana-5", "ana-6"];
  const { vendedores, ordenDeVendedores } = await buscar({ q: "ana" }, { profiles: ids.map(vendedor) });
  assert.deepEqual(vendedores, ids.slice(0, 4));
  assert.equal(ordenDeVendedores, "es_vendedor.desc.nullslast,average_rating.desc.nullslast,id.asc");
});

test("sin resultados se puede pedir, y se dice dónde suele estar", async () => {
  const { vacio } = await buscar({ q: " plomero " });
  assert.deepEqual(vacio, {
    texto: "plomero", radio: null, sinFiltros: null, primeraPagina: null, sePuedePedir: true,
    categorias: [{ slug: "servicios-hogar", nombre: "Servicios del Hogar" }],
  });
});

test("sin resultados con zona y filtros: dice hasta dónde se buscó, y quitar los filtros conserva lo escrito", async () => {
  const { vacio } = await buscar({ q: "a & b", tipo: "servicio", price_max: "100" }, { conUbicacion: true });
  assert.equal(vacio?.radio, 10_000);
  assert.equal(vacio?.sinFiltros, "/buscar?q=a+%26+b");
});

test("el nombre de alguien, o una o dos letras, no se ofrecen para pedir", async () => {
  assert.equal((await buscar({ q: "ana" }, { profiles: [vendedor("ana-1")] })).vacio?.sePuedePedir, false);
  assert.equal((await buscar({ q: "tv" })).vacio?.sePuedePedir, false);
});

test("una categoría vacía sin nada escrito no propone buscar otra vez", async () => {
  const { vacio } = await buscar({ category: "comida" });
  assert.deepEqual(vacio, { texto: "", radio: null, sinFiltros: "/buscar", primeraPagina: null, sePuedePedir: false, categorias: [] });
});
