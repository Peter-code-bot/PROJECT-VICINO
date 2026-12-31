/**
 * El buscador le pide a la base la página ya filtrada, en orden y con su total: con los filtros
 * aplicados después, sobre las primeras 300 o 500 de la zona, una publicación que sí cumplía podía
 * no salir. Los datos de cada una se leen después, con los permisos de quien busca.
 *
 * Corre la página real con supabase-js de verdad. Qué ids da la base lo prueba
 * scripts/test-buscar-por-paginas-sql.ts.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, buscarPorProp, cargarReal, espia } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type Fila, type OpcionesSupabaseFalso, type RespuestaFalsa } from "../../../lib/pruebas/supabase-falso";
import { fetchConLimite } from "../../../lib/supabase/fetch-con-limite";

type Pagina = { default: (props: { searchParams: Promise<Record<string, string>> }) => Promise<unknown> };
type Resultados = { total: number; ids: string[] };

const REALES = ["@vicino/shared", "@/lib/catalogo/buscar-publicaciones", "@/lib/catalogo/estado-consulta", "@/lib/geo/radius", "@/lib/geo/location-storage", "@/lib/geo/punto-en-direccion", "@/lib/geo/orden-por-cercania", "@/lib/university", "@/lib/perfil/cuentas-de-publicaciones", "@/lib/precio/leer-unidades"];
const SinResultados = () => null;
const Enlace = () => null;

const fila = (id: string): Fila => ({
  id, titulo: id, precio: 10, imagen_principal: null, categoria: "comida", slug: id, precio_negociable: false, modo_precio: "fijo",
  created_at: "2026-12-20T12:00:00Z", ventas_count: 0, product_categories: [],
  profiles: { nombre: "Ana", trust_level: "nuevo", is_verified: id === "pan", average_rating: 0, reviews_count: 0, es_vendedor: true, seller_type: null, nombre_negocio: null },
});

interface Caso {
  resultados?: Resultados | RespuestaFalsa;
  tablas?: OpcionesSupabaseFalso["tablas"];
  errores?: OpcionesSupabaseFalso["errores"];
  ubicacion?: string;
  universidad?: string[];
  unidades?: Fila[];
}

async function buscar(params: Record<string, string>, { resultados = { total: 0, ids: [] }, tablas, errores, ubicacion, universidad, unidades = [] }: Caso = {}) {
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: null,
    errores,
    tablas: {
      // PostgREST no promete orden: aquí llegan al revés de como se pidieron.
      products_services: (url) => (/^in\.\((.*)\)$/.exec(url.searchParams.get("id") ?? "")?.[1]?.split(",") ?? []).reverse().map(fila),
      ...tablas,
    },
    rpc: {
      buscar_publicaciones: () => ("status" in resultados ? resultados : { status: 200, body: [resultados] }),
      unidades_de_precio: () => ({ status: 200, body: unidades }),
    },
  });
  const captureException = espia<[unknown]>();
  const { default: Buscar } = await cargarReal<Pagina>("app/(marketplace)/buscar/page.tsx", {
    stubs: {
      "@sentry/nextjs": { captureException },
      "next/link": { default: Enlace },
      "next/headers": { cookies: async () => ({ get: (nombre: string) => (nombre === "vicino_location" && ubicacion ? { value: ubicacion } : undefined) }) },
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/lib/session-auth": { usuarioOInvitado: async () => (universidad ? { id: "yo" } : null) },
      "@/lib/university-data": { getViewerUniversity: async () => (universidad ? "BUAP" : null), getUniversitySellerIds: async () => universidad },
      "@/components/buscar/sin-resultados": { SinResultados },
    },
    aislarEntrada: { reales: REALES },
  });
  const pantalla = await Buscar({ searchParams: Promise.resolve(params) });
  const cuerpos = (recurso: string) => peticiones.filter((p) => p.recurso === recurso).map((p) => p.cuerpo);
  return {
    pedido: cuerpos("rpc/buscar_publicaciones"),
    unidadesPedidas: cuerpos("rpc/unidades_de_precio"),
    recursos: peticiones.map((p) => p.recurso),
    tarjetas: buscarPorProp(pantalla, "metricSurface", params.category ? "categoria" : "buscar"),
    medida: buscarPorProp(pantalla, "data-navigation-kind", "search")[0]?.["data-interaccion-categoria"],
    fallos: buscarPorProp(pantalla, "section", "los resultados de búsqueda").length,
    avisos: captureException.llamadas.length,
    vacio: buscarElementos(pantalla, SinResultados)[0]?.props,
    /** «Anterior» y «Siguiente»; los números traen `aria-current` o son un cuadro de 36 px. */
    lados: buscarElementos(pantalla, Enlace).map((e) => e.props as Record<string, unknown>).filter((p) => /[?&]page=/.test(String(p.href)) && !String(p.className).includes("w-9")),
    texto: JSON.stringify(pantalla),
  };
}

const COMIDA = { categories: [{ id: "c1", activo: true }] };

test("todo lo que se eligió va en una sola petición, y la base corta la página", async () => {
  const { pedido, recursos } = await buscar(
    { q: "pan", category: "comida", tipo: "producto", price_min: "50", price_max: "200.5", sort: "price_asc", page: "3", lat: "19.04371", lng: "-98.19872", radio: "5000" },
    { tablas: COMIDA },
  );
  assert.deepEqual(pedido, [{
    p_texto: "pan", p_categoria: "comida", p_tipo: "producto", p_precio_min: 50, p_precio_max: 200.5,
    p_lat: 19.044, p_lng: -98.199, p_radio: 5000, p_orden: "price_asc", p_desde: 40, p_cuantas: 20,
  }]);
  assert.ok(!recursos.includes("rpc/search_nearby_products_v4") && !recursos.includes("product_categories"), recursos.join(" "));
});

test("sin nada escrito ni ubicación pide lo más nuevo; con la ubicación guardada, lo más cercano", async () => {
  assert.deepEqual((await buscar({})).pedido, [{ p_orden: "newest", p_desde: 0, p_cuantas: 20 }]);
  assert.deepEqual((await buscar({}, { ubicacion: "19.0437,-98.1987" })).pedido,
    [{ p_lat: 19.0437, p_lng: -98.1987, p_radio: 10_000, p_orden: "nearest", p_desde: 0, p_cuantas: 20 }]);
});

test("las tarjetas salen en el orden que dio la base, con su sello y su unidad", async () => {
  const { tarjetas, unidadesPedidas, texto, fallos, avisos } = await buscar({ page: "2" }, {
    resultados: { total: 43, ids: ["tacos", "pan", "cafe"] }, ubicacion: "19.0437,-98.1987", unidades: [{ id: "cafe", unidad_precio: "kilo" }],
  });
  assert.deepEqual(tarjetas.map((t) => [t.id, (t.vendedor as { is_verified: boolean }).is_verified, t.unidadPrecio]),
    [["tacos", false, undefined], ["pan", true, undefined], ["cafe", false, "kilo"]]);
  assert.deepEqual(unidadesPedidas, [{ p_ids: ["tacos", "pan", "cafe"] }], "una sola petición");
  assert.match(texto, /\["Página ",2," de ",3\]/);
  assert.deepEqual({ fallos, avisos }, { fallos: 0, avisos: 0 });
});

test("en el teléfono los botones de los lados son solo la flecha: con la palabra, cinco páginas no caben", async () => {
  const { lados } = await buscar({ page: "4" }, { resultados: { total: 160, ids: ["pan"] } });
  assert.deepEqual(lados.map((l) => l.href), ["/buscar?page=3", "/buscar?page=5"]);
  for (const [i, nombre] of ["Anterior", "Siguiente"].entries()) {
    // La palabra sigue ahí para quien usa lector de pantalla, y se ve desde 640 px.
    const palabra = [lados[i]?.children].flat().find((c) => (c as { type?: string })?.type === "span") as { props: { className: string; children: string } };
    assert.deepEqual(palabra?.props, { className: "sr-only sm:not-sr-only", children: nombre });
    for (const clase of ["min-h-11", "min-w-11"]) assert.ok(String(lados[i]?.className).split(" ").includes(clase), `${nombre} ${clase}`);
  }
});

test("una que se ocultó mientras tanto no sale, y las demás sí", async () => {
  const { tarjetas } = await buscar({}, { resultados: { total: 3, ids: ["tacos", "pan", "cafe"] }, tablas: { products_services: [fila("cafe"), fila("tacos")] } });
  assert.deepEqual(tarjetas.map((t) => t.id), ["tacos", "cafe"]);
});

test("una página más allá del total no pide nada más, no dice «Página 9 de 3» y ofrece volver a la primera", async () => {
  const { recursos, vacio, texto, fallos, avisos } = await buscar({ q: "pan", page: "9" }, { resultados: { total: 43, ids: [] } });
  assert.ok(!recursos.includes("products_services") && !recursos.includes("rpc/unidades_de_precio"), recursos.join(" "));
  assert.equal(vacio?.primeraPagina, "/buscar?q=pan");
  assert.ok(!texto.includes("Página ") && !texto.includes("page=8"));
  assert.deepEqual({ fallos, avisos }, { fallos: 0, avisos: 0 });
});

test("las de una universidad: solo de sus cuentas, y sin ninguna no se abre a todo el catálogo", async () => {
  for (const universidad of [["ana", "beto"], []]) {
    const { pedido } = await buscar({ category: "universidad", subcategory: "comida" }, { universidad, tablas: COMIDA });
    assert.deepEqual(pedido, [{ p_categoria: "comida", p_solo_de: universidad, p_orden: "newest", p_desde: 0, p_cuantas: 20 }]);
  }
});

test("una categoría se mide solo si está encendida", async () => {
  assert.equal((await buscar({ category: "comida" }, { tablas: COMIDA })).medida, "comida");
  assert.equal((await buscar({ category: "comida" }, { tablas: { categories: [{ id: "c1", activo: false }] } })).medida, undefined);
  assert.equal((await buscar({ category: "no-existe" }, { tablas: { categories: [] } })).medida, undefined);
});

test("lo que no vale en la dirección no viaja ni rompe la búsqueda", async () => {
  const { pedido } = await buscar({ q: " ", category: "", tipo: "otra", price_min: "abc", price_max: "Infinity", page: "2.7", sort: "nada" });
  assert.deepEqual(pedido, [{ p_texto: " ", p_orden: "newest", p_desde: 20, p_cuantas: 20 }]);
  assert.equal(((await buscar({ page: "1e30" })).pedido[0] as { p_desde: number }).p_desde, 2_147_483_647);
  // «ñ» escrita en dos partes, como la manda un teclado de Mac.
  assert.equal(((await buscar({ q: "pin\u0303ata" })).pedido[0] as { p_texto: string }).p_texto, "piñata");
});

const CAIDA = { status: 500, body: { code: "XX000", message: "caída", details: null, hint: null } };
/** Lo que contesta PostgREST cuando la base no tiene la función. */
const SIN_LA_FUNCION = { status: 404, body: { code: "PGRST202", message: "Could not find the function public.buscar_publicaciones in the schema cache", details: null, hint: null } };

for (const [que, resultados] of [["falla", CAIDA], ["no tiene la función", SIN_LA_FUNCION]] as const) {
  test(`si la base ${que}, se dice, y no se busca de otra manera`, async () => {
    for (const ubicacion of [undefined, "19.0437,-98.1987"]) {
      const { fallos, avisos, recursos } = await buscar({ q: "pan", category: "comida" }, { resultados, ubicacion, tablas: COMIDA });
      assert.deepEqual([fallos, avisos], [1, 1]);
      assert.deepEqual(recursos.toSorted(), ["categories", "profiles", "rpc/buscar_publicaciones"]);
    }
  });
}

test("si no se pueden leer los datos de las que salieron, también se dice", async () => {
  const { fallos, avisos } = await buscar({}, { resultados: { total: 1, ids: ["pan"] }, errores: { products_services: CAIDA } });
  assert.deepEqual([fallos, avisos], [1, 1]);
});

test("si la base no contesta, la búsqueda se corta como las demás lecturas", async () => {
  let corte: AbortSignal | null | undefined;
  const red = fetchConLimite(async (_url, init) => { corte = init?.signal; return new Response("{}"); }, "https://proyecto.invalid");
  await red("https://proyecto.invalid/rest/v1/rpc/buscar_publicaciones", { method: "POST" });
  assert.ok(corte, "sin su lugar en RPC_LECTURA esperaría sin límite");
});
