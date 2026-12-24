/**
 * Las páginas del buscador no se pisan: dos publicaciones con el mismo precio, las mismas
 * ventas o la misma fecha siempre salen en el mismo orden, y una página que ya no existe
 * dice que no hay resultados en vez de avisar de un fallo.
 *
 * Corre la página real con supabase-js de verdad.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, buscarPorProp, cargarReal, espia } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type Fila, type OpcionesSupabaseFalso } from "../../../lib/pruebas/supabase-falso";

/** Lo que se enseña cuando no salió nada: aquí solo importa qué recibe; lo que pinta está en sin-resultados.test.ts. */
const SinResultados = () => null;

type Pagina = { default: (props: { searchParams: Promise<Record<string, string>> }) => Promise<unknown> };

const REALES = ["@vicino/shared", "@/lib/catalogo/buscar-publicaciones", "@/lib/geo/radius", "@/lib/geo/location-storage", "@/lib/geo/orden-por-cercania", "@/lib/catalogo/estado-consulta", "@/lib/university", "@/lib/perfil/cuentas-de-publicaciones", "@/lib/precio/leer-unidades"];

const fila = (id: string, cambios: Fila = {}): Fila => ({
  id, titulo: id, precio: 10, imagen_principal: null, categoria: "comida", slug: id, precio_negociable: false, modo_precio: "fijo",
  created_at: "2026-12-20T12:00:00Z", ventas_count: 0, tipo: "producto", profiles: null, product_categories: [], ...cambios,
});
const vendedor = (id: string): Fila => ({
  id, nombre: id, avatar_url: null, trust_level: "nuevo", average_rating: 0, reviews_count: 0, es_vendedor: true, seller_type: null, nombre_negocio: null,
});

async function buscar(params: Record<string, string>, base: Omit<OpcionesSupabaseFalso, "usuario">, conUbicacion = false) {
  const { cliente, peticiones } = crearSupabaseFalso({ usuario: null, ...base });
  const captureException = espia<[unknown]>();
  const { default: Buscar } = await cargarReal<Pagina>("app/(marketplace)/buscar/page.tsx", {
    stubs: {
      "@sentry/nextjs": { captureException },
      "next/headers": { cookies: async () => ({ get: (n: string) => (conUbicacion && n === "vicino_location" ? { value: "19.0437,-98.1987" } : undefined) }) },
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/lib/session-auth": { usuarioOInvitado: async () => null },
      "@/components/buscar/sin-resultados": { SinResultados },
      "@/lib/university-data": { getViewerUniversity: async () => null, getUniversitySellerIds: async () => [] },
    },
    aislarEntrada: { reales: REALES },
  });
  const pantalla = await Buscar({ searchParams: Promise.resolve(params) });
  const parametro = (recurso: string, nombre: string) => {
    const peticion = peticiones.find((p) => p.recurso === recurso);
    assert.ok(peticion, `pidió ${recurso}`);
    return new URL(peticion.url).searchParams.get(nombre) ?? "";
  };
  return {
    parametro,
    cuerpo: peticiones.find((p) => p.recurso === "rpc/search_nearby_products_v4")?.cuerpo as { seller_ids?: string[] } | undefined,
    avisos: captureException.llamadas.length,
    fallos: buscarPorProp(pantalla, "section", "los resultados de búsqueda").length,
    tarjetas: buscarPorProp(pantalla, "metricSurface", params.category ? "categoria" : "buscar").map(({ id }) => id),
    vendedores: buscarPorProp(pantalla, "size", "md").map(({ name }) => name),
    vacio: buscarElementos(pantalla, SinResultados)[0]?.props,
  };
}

for (const [sort, primero] of [
  ["price_asc", "precio.asc.nullslast,"],
  ["price_desc", "precio.desc.nullslast,"],
  ["most_sold", "ventas_count.desc.nullslast,"],
  ["newest", ""],
] as const) {
  test(`«${sort}»: el empate se deshace por fecha y luego por id`, async () => {
    const { parametro } = await buscar({ sort }, { tablas: { products_services: [fila("pan")] } });
    assert.equal(parametro("products_services", "order"), `${primero}created_at.desc.nullslast,id.desc`);
  });

  test(`«${sort}» dentro de una categoría: el mismo desempate, venga como venga de la base`, async () => {
    const filas = [
      fila("a", { created_at: null }),
      fila("b"),
      fila("c"),
      fila("d", { created_at: "2026-12-21T12:00:00Z" }),
    ];
    const pedir = (products_services: Fila[]) => buscar({ category: "comida", sort }, {
      tablas: { products_services, categories: [{ id: "c1", activo: true }], product_categories: filas.map(({ id }) => ({ product_id: id })) },
    });
    assert.deepEqual((await pedir(filas)).tarjetas, ["d", "c", "b", "a"]);
    assert.deepEqual((await pedir([...filas].reverse())).tarjetas, ["d", "c", "b", "a"]);
  });
}

test("las publicaciones de todos los vendedores que coinciden entran; arriba se enseñan cuatro", async () => {
  const ids = ["ana-1", "ana-2", "ana-3", "ana-4", "ana-5", "ana-6"];
  const base = { tablas: { profiles: ids.map(vendedor), products_services: [fila("pan")] }, rpc: { search_nearby_products_v4: () => ({ status: 200, body: [] }) } };

  const enMexico = await buscar({ q: "ana" }, base);
  assert.ok(enMexico.parametro("products_services", "or").includes(`creador_id.in.(${ids.join(",")})`), enMexico.parametro("products_services", "or"));
  assert.deepEqual(enMexico.vendedores, ids.slice(0, 4));

  assert.deepEqual((await buscar({ q: "ana" }, base, true)).cuerpo?.seller_ids, ids);
});

test("los vendedores que coinciden salen siempre en el mismo orden, primero quien vende", async () => {
  const { parametro } = await buscar({ q: "ana" }, { tablas: { profiles: [vendedor("ana-1")], products_services: [] } });
  assert.equal(parametro("profiles", "order"), "es_vendedor.desc.nullslast,average_rating.desc.nullslast,id.asc");
});

/** Lo que contesta PostgREST cuando se pide una página más allá del total. */
const MAS_ALLA = { status: 416, body: { code: "PGRST103", details: "An offset of 180 was requested, but there are only 5 rows.", hint: null, message: "Requested range not satisfiable" } };

test("una página más allá del total dice que no hay resultados, no que algo falló", async () => {
  const { fallos, avisos, vacio } = await buscar({ page: "10", q: "pan" }, { errores: { products_services: MAS_ALLA } });
  assert.deepEqual({ fallos, avisos }, { fallos: 0, avisos: 0 });
  assert.equal(vacio?.primeraPagina, "/buscar?q=pan");
});

test("sin resultados se puede pedir, y se dice dónde suele estar", async () => {
  const { vacio } = await buscar({ q: " plomero " }, { tablas: { products_services: [], profiles: [] } });
  assert.deepEqual(vacio, {
    texto: "plomero", radio: null, sinFiltros: null, primeraPagina: null, sePuedePedir: true,
    categorias: [{ slug: "servicios-hogar", nombre: "Servicios del Hogar" }],
  });
});

test("sin resultados con zona y filtros: dice hasta dónde se buscó, y quitar los filtros conserva lo escrito", async () => {
  const { vacio } = await buscar({ q: "a & b", tipo: "servicio", price_max: "100" },
    { tablas: { products_services: [], profiles: [] }, rpc: { search_nearby_products_v4: () => ({ status: 200, body: [] }) } }, true);
  assert.equal(vacio?.radio, 10_000);
  assert.equal(vacio?.sinFiltros, "/buscar?q=a+%26+b");
});

test("el nombre de alguien, o una o dos letras, no se ofrecen para pedir", async () => {
  assert.equal((await buscar({ q: "ana" }, { tablas: { products_services: [], profiles: [vendedor("ana-1")] } })).vacio?.sePuedePedir, false);
  assert.equal((await buscar({ q: "tv" }, { tablas: { products_services: [], profiles: [] } })).vacio?.sePuedePedir, false);
});

test("una categoría vacía sin nada escrito no propone buscar otra vez", async () => {
  const { vacio } = await buscar({ category: "comida" }, { tablas: { products_services: [], categories: [{ id: "c1", activo: true }], product_categories: [] } });
  assert.deepEqual(vacio, { texto: "", radio: null, sinFiltros: "/buscar", primeraPagina: null, sePuedePedir: false, categorias: [] });
});

test("un fallo de verdad se sigue diciendo", async () => {
  const { fallos, avisos } = await buscar({ page: "10" }, { errores: { products_services: { status: 500, body: { code: "XX000", message: "caída", details: null, hint: null } } } });
  assert.deepEqual({ fallos, avisos }, { fallos: 1, avisos: 1 });
});
