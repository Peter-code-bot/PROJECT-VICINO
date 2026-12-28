/**
 * Con ubicación, las filas de categoría y del campus van de lo más cercano a lo más
 * lejano; sin ella, sale primero lo más nuevo. Si la distancia no se pudo consultar,
 * las categorías salen por fecha, y el campus y «Cerca de ti» dicen que fallaron.
 * «Recientes» va siempre por fecha.
 *
 * Corre el cargador real del inicio con supabase-js de verdad. La base contesta
 * como search_nearby_products_v4: por distancia solo si se le pide, por fecha si
 * no, y nunca más de 300 filas.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal, sentryEspia } from "./pruebas/cargar-real";
import { crearSupabaseFalso, type Fila } from "./pruebas/supabase-falso";

type Lista = { id: string; distance_meters?: number | null }[];
type Valor = {
  all: Lista;
  categoryCarousels: [string, Lista][];
  universityProducts: Lista;
  universityCarousels: [string, Lista][];
  universityFailure: unknown;
  masProductosInitialCursor: string | null;
  cercaDeTiResultado: { products: Lista; error?: string };
  fueraDeTuZona: { products: Lista; error?: string };
};
type Inicio = { getHomeSession: (busqueda: object, contexto: never) => Promise<{ value: Valor }> };
type Argumentos = { radius_meters: number; sort_by_distance?: boolean; result_limit?: number; restrict_seller_mode?: boolean; seller_ids?: string[] };
type Publicada = { id: string; minutos: number; metros: number; categoria: string; tienda: string };

/** Una publicación de hace tantos minutos, a tantos metros. */
const publicada = (id: string, minutos: number, metros: number, categoria = "comida", tienda = "otra"): Publicada =>
  ({ id, minutos, metros, categoria, tienda });

const fecha = (minutos: number) => new Date(Date.UTC(2026, 11, 22, 12) - minutos * 60_000).toISOString();

const fila = ({ id, minutos, metros, categoria }: Publicada, conDistancia: boolean): Fila => ({
  id, titulo: id, precio: 10, imagen_principal: null, categoria, slug: id, precio_negociable: false, modo_precio: "fijo",
  created_at: fecha(minutos), ventas_count: 0, tipo: "producto", tipo_entrega: "recoger",
  distance_meters: conDistancia ? metros : null,
  profiles: { nombre: "Tienda", trust_level: "nuevo", average_rating: 0, reviews_count: 0 },
  product_categories: [{ is_primary: true, categories: { slug: categoria, nombre: categoria } }],
});

const porFecha = (a: Publicada, b: Publicada) => a.minutos - b.minutos;

interface Caso {
  usuario?: { id: string } | null;
  ubicacion?: string | null;
  universidad?: string | null;
  distanciaCaida?: boolean;
  /** Los metros a la redonda que la persona eligió. */
  radio?: string;
  /** Desde qué radio la base ya no contesta. */
  caidaDesde?: number;
  /** Aquí se apunta cada búsqueda por distancia: «radio×cuántas». */
  busquedas?: string[];
}

async function inicio(publicadas: readonly Publicada[], { usuario = { id: "yo" }, ubicacion = "19.0437,-98.1987", universidad = null, distanciaCaida = false, radio, caidaDesde = Infinity, busquedas = [] }: Caso = {}) {
  const { cliente } = crearSupabaseFalso({
    usuario,
    tablas: { profiles: [{ es_vendedor: false }], products_services: publicadas.toSorted(porFecha).map((p) => fila(p, false)) },
    rpc: {
      search_nearby_products_v4: (cuerpo) => {
        const { radius_meters: alrededor, sort_by_distance: porDistancia = false, result_limit: pedidas = 150, restrict_seller_mode: soloTiendas = false, seller_ids: tiendas = [] } = cuerpo as Argumentos;
        if (porDistancia && !soloTiendas) busquedas.push(`${alrededor}×${pedidas}`);
        if (porDistancia && (distanciaCaida || alrededor >= caidaDesde)) return { status: 500, body: { code: "57014", message: "canceling statement due to statement timeout" } };
        const filas = publicadas
          .filter(({ tienda, metros }) => metros <= alrededor && (!soloTiendas || tiendas.includes(tienda)))
          .toSorted((a, b) => (porDistancia ? a.metros - b.metros : 0) || porFecha(a, b))
          .slice(0, Math.min(pedidas, 300));
        return { status: 200, body: filas.map((p) => fila(p, porDistancia)) };
      },
    },
  });
  const { getHomeSession } = await cargarReal<Inicio>("lib/home-session-data.ts", {
    stubs: {
      "next/headers": { cookies: async () => ({ get: (nombre: string) => ({ vicino_location: ubicacion, vicino_radius: radio } as Record<string, string | null | undefined>)[nombre] ? { value: nombre === "vicino_radius" ? radio : ubicacion } : undefined }) },
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/lib/university-data": { getViewerUniversity: async () => universidad, getUniversitySellerIds: async () => ["campus"] },
      "@sentry/nextjs": sentryEspia(),
    },
  });
  return (await getHomeSession({ feed: "parati" }, { supabase: cliente, user: usuario } as never)).value;
}

const leer = (lista: Lista) => lista.map(({ id }) => id).join(" ");
/** «p1 p2 p3»: los números van de `desde` a `hasta`, también hacia atrás. */
const seguidas = (desde: number, hasta: number) =>
  Array.from({ length: Math.abs(hasta - desde) + 1 }, (_, i) => `p${desde + Math.sign(hasta - desde) * i}`).join(" ");
/** p1 es la más nueva y la más lejana; la última, la más vieja y la más cercana. */
const alReves = (cuantas: number) => Array.from({ length: cuantas }, (_, i) => publicada(`p${i + 1}`, i + 1, (cuantas - i) * 10));

test("«Recientes» sigue por fecha, también con ubicación", async () => {
  const { all } = await inicio(alReves(120));
  assert.equal(leer(all), seguidas(1, 120));
});

test("cada categoría va de lo más cercano a lo más lejano y las filas no cambian de lugar", async () => {
  const { categoryCarousels } = await inicio([
    publicada("pan", 1, 5000), publicada("tacos", 2, 1000), publicada("cafe", 3, 3000),
    publicada("silla", 4, 4000, "hogar"), publicada("mesa", 5, 200, "hogar"),
    // Dos filas del mismo tamaño: va antes la de lo más nuevo, aunque quede más lejos.
    publicada("falda", 0, 9000, "ropa"), publicada("novela", 6, 10, "libros"),
  ]);
  assert.deepEqual(
    categoryCarousels.map(([slug, lista]) => [slug, leer(lista)]),
    [["comida", "tacos cafe pan"], ["hogar", "mesa silla"], ["ropa", "falda"], ["libros", "novela"]],
  );
});

test("una categoría con más de 100 publicaciones también sale entera por cercanía", async () => {
  const { categoryCarousels } = await inicio(alReves(120));
  assert.deepEqual(categoryCarousels.map(([slug, lista]) => [slug, leer(lista)]), [["comida", seguidas(120, 1)]]);
});

test("el campus también va de lo más cercano a lo más lejano, y solo trae lo del campus", async () => {
  const { universityProducts, universityCarousels } = await inicio([
    publicada("ajena", 0, 10),
    publicada("apuntes", 1, 5000, "libros", "campus"), publicada("calculadora", 2, 100, "libros", "campus"), publicada("bata", 3, 2500, "libros", "campus"),
  ], { universidad: "BUAP" });
  assert.equal(leer(universityProducts), "calculadora bata apuntes");
  assert.deepEqual(universityCarousels.map(([slug, lista]) => [slug, leer(lista)]), [["libros", "calculadora bata apuntes"]]);
});

test("«Más productos» sigue desde la más vieja de las 150: no repite ni se salta ninguna", async () => {
  const { all, masProductosInitialCursor } = await inicio(alReves(200));
  assert.equal(leer(all.slice(20)), seguidas(21, 150));
  assert.equal(masProductosInitialCursor, `${fecha(150)}|p150`);
});

test("en las demás filas la distancia solo sirve para ordenar: no viaja al teléfono", async () => {
  const { all, categoryCarousels, universityProducts, universityCarousels, cercaDeTiResultado } = await inicio([
    publicada("pan", 1, 5000), publicada("apuntes", 2, 100, "libros", "campus"),
  ], { universidad: "BUAP" });
  const filas = [all, universityProducts, ...[...categoryCarousels, ...universityCarousels].map(([, lista]) => lista)];
  assert.deepEqual(filas.map(leer), ["pan apuntes", "apuntes", "pan", "apuntes", "apuntes"]);
  assert.deepEqual(filas.flat().filter(({ distance_meters }) => distance_meters != null), []);
  assert.ok(cercaDeTiResultado.products.every(({ distance_meters }) => distance_meters), "«Cerca de ti» sí la enseña");
});

test("«Cerca de ti» sigue mandando 20 al teléfono, no las que se usan para ordenar", async () => {
  const { cercaDeTiResultado } = await inicio(alReves(60));
  assert.equal(leer(cercaDeTiResultado.products), seguidas(60, 41));
});

test("sin ubicación, primero lo más nuevo", async () => {
  const { all, categoryCarousels, cercaDeTiResultado } = await inicio(alReves(30), { ubicacion: null });
  assert.equal(leer(all), seguidas(1, 30));
  assert.equal(leer(categoryCarousels[0]?.[1] ?? []), seguidas(1, 30));
  assert.deepEqual(cercaDeTiResultado, { products: [] });
});

test("sin sesión es igual: con ubicación, lo más cercano; sin ella, lo más nuevo", async () => {
  for (const [ubicacion, esperadas] of [["19.0437,-98.1987", seguidas(30, 1)], [null, seguidas(1, 30)]] as const) {
    const { categoryCarousels } = await inicio(alReves(30), { usuario: null, ubicacion });
    assert.equal(leer(categoryCarousels[0]?.[1] ?? []), esperadas);
  }
});

const LEJOS = [publicada("cholula", 1, 12_000), publicada("atlixco", 2, 31_000), publicada("tehuacan", 3, 110_000)];

test("con la zona vacía va lo más cercano fuera de ella, con su distancia y hasta donde llega la búsqueda", async () => {
  const busquedas: string[] = [];
  const { all, cercaDeTiResultado, fueraDeTuZona } = await inicio(LEJOS, { busquedas });
  assert.deepEqual([all, cercaDeTiResultado.products], [[], []]);
  assert.deepEqual(fueraDeTuZona.products.map(({ id, distance_meters }) => [id, distance_meters]), [["cholula", 12_000], ["atlixco", 31_000]]);
  assert.deepEqual(busquedas, ["10100×300", "50100×20"], "una búsqueda más, con solo las que se enseñan");
});

test("con algo en la zona, sin ubicación o con la distancia al máximo no se busca de más", async () => {
  const casos: [Publicada[], Caso, string[]][] = [
    [[...LEJOS, publicada("aqui", 4, 500)], {}, ["10100×300"]],
    [LEJOS, { ubicacion: null }, []],
    [[publicada("tehuacan", 3, 110_000)], { radio: "50000" }, ["50100×300"]],
    [LEJOS, { distanciaCaida: true }, ["10100×300"]],
  ];
  for (const [publicadas, caso, esperadas] of casos) {
    const busquedas: string[] = [];
    const { fueraDeTuZona } = await inicio(publicadas, { ...caso, busquedas });
    assert.deepEqual([busquedas, fueraDeTuZona], [esperadas, { products: [] }]);
  }
});

test("si lo de fuera de la zona no se pudo consultar, lo dice y lo demás sale igual", async () => {
  const { cercaDeTiResultado, fueraDeTuZona } = await inicio(LEJOS, { caidaDesde: 20_000 });
  assert.deepEqual(cercaDeTiResultado, { products: [] });
  assert.deepEqual(fueraDeTuZona.products, []);
  assert.ok(fueraDeTuZona.error);
});

test("si la distancia no se pudo consultar, las categorías salen por fecha, y el campus y «Cerca de ti» lo dicen", async () => {
  const { all, categoryCarousels, cercaDeTiResultado, universityFailure } = await inicio(alReves(30), { distanciaCaida: true, universidad: "BUAP" });
  assert.equal(leer(all), seguidas(1, 30));
  assert.equal(leer(categoryCarousels[0]?.[1] ?? []), seguidas(1, 30));
  assert.deepEqual(cercaDeTiResultado.products, []);
  assert.ok(cercaDeTiResultado.error);
  assert.ok(universityFailure);
});
