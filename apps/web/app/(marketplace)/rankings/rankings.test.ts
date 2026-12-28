/**
 * La tira del inicio y «Activar ubicación» ya no ponen la zona de la persona en
 * la URL de /rankings: cuentan con que la pagina la lee de la cookie. Aqui se
 * comprueba ese otro extremo, y que los enlaces viejos, que si llevan lat y
 * lng, siguen valiendo.
 *
 * Quien no ha dado su zona llega desde la tira del inicio con las coordenadas
 * por defecto en el enlace y ve el podio del centro de Puebla: la cabecera no
 * dice «cerca de ti», dice de que zona es ese podio.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";

type Pagina = typeof import("./page");
interface Consulta { category_id: string; user_lat: number; user_lng: number }
interface Elemento { type: (props: object) => Promise<unknown>; props: object }

const CATEGORIA = { id: "c1", nombre: "Comida", slug: "comida" };
const OTRA = { id: "c2", nombre: "Ropa", slug: "ropa" };
const VENDEDORES = [1, 2, 3, 4].map((rank) => ({ rank, seller_id: `v${rank}`, display_name: `Tienda ${rank}`, foto: null, composite_score: 100 - rank }));
const Tarjeta = () => null;
const Podio = () => null;
const Aviso = () => null;
const Cabecera = () => null;

interface Opciones { fallan?: string[]; sinVentas?: string[] }

/** El contenido de /rankings con esas cookies y esa URL. */
async function pintar(galletas: Record<string, string>, url: Record<string, string>, { fallan = [], sinVentas = [] }: Opciones = {}) {
  const consultas: Consulta[] = [];
  const sentry = sentryEspia();
  const { default: RankingsPage } = await cargarReal<Pagina>("app/(marketplace)/rankings/page.tsx", {
    stubs: {
      "next/headers": { cookies: async () => ({ get: (nombre: string) => (Object.hasOwn(galletas, nombre) ? { name: nombre, value: galletas[nombre] } : undefined) }) },
      "@/lib/rankings/queries": {
        currentPeriodInMexicoCity: () => "2026-12",
        getAvailablePeriods: async () => [{ period: "2026-12", is_frozen: false }],
        getCategories: async () => [CATEGORIA, OTRA],
        getActiveCategoryIdsForPeriod: async () => [CATEGORIA.id, OTRA.id],
        getRankingHiperlocal: async (consulta: Consulta) => {
          consultas.push(consulta);
          if (fallan.includes(consulta.category_id)) throw new Error("get_ranking_hiperlocal failed: statement timeout");
          return sinVentas.includes(consulta.category_id) ? [] : VENDEDORES;
        },
      },
      "@sentry/nextjs": sentry,
      "@/components/shared/catalog-query-state": { CatalogQueryState: Aviso },
      "@/components/rankings/activate-location-card": { ActivateLocationCard: Tarjeta },
      "@/components/rankings/podio-ranking": { PodioRanking: Podio },
      "@/components/rankings/ranking-header": { RankingHeader: Cabecera },
    },
    aislarEntrada: { reales: ["react", "@/lib/geo/radius", "@/lib/catalogo/estado-consulta"] },
  });
  // La pagina devuelve su contenido dentro de un Suspense, sin pintarlo.
  const contenido = (await RankingsPage({ searchParams: Promise.resolve(url) })).props.children as Elemento;
  return { arbol: await contenido.type(contenido.props), consultas, reportes: sentry.captureException.llamadas.length };
}

/** Lo que /rankings ensena con esas cookies y esa URL, y desde que punto pidio el ranking. */
async function abrir(galletas: Record<string, string>, url: Record<string, string>, opciones?: Opciones) {
  const { arbol, consultas: [consulta], reportes } = await pintar(galletas, url, opciones);
  return {
    ensena: buscarElementos(arbol, Aviso).length ? "que no cargaron" : buscarElementos(arbol, Podio).length ? "el podio" : buscarElementos(arbol, Tarjeta).length ? "activar ubicacion" : "otra cosa",
    desde: consulta && [consulta.user_lat, consulta.user_lng],
    /** De donde dice la cabecera que son. */
    zona: buscarElementos(arbol, Cabecera).map(({ props }) => (props?.cercaDeTi ? "cerca de ti" : props?.zona ?? "sin zona")).join(),
    reportes,
  };
}

test("con la zona en la cookie y sin coordenadas en la URL, /rankings ensena el podio de esa zona", async () => {
  assert.deepEqual(await abrir({ vicino_location: "19.072,-98.224" }, { category: "c1" }), { ensena: "el podio", desde: [19.072, -98.224], zona: "cerca de ti", reportes: 0 });
});

test("sin zona y sin coordenadas en la URL, /rankings pide activar la ubicacion", async () => {
  assert.equal((await abrir({}, { category: "c1" })).ensena, "activar ubicacion");
});

test("la tarjeta de activar la ubicacion va separada de los bordes, haya o no ventas cerca", async () => {
  for (const sinVentas of [[], ["c1", "c2"]]) {
    const { arbol } = await pintar({}, {}, { sinVentas });
    const cajas = buscarElementos(arbol, "div").filter(({ props }) => (props?.children as { type?: unknown } | undefined)?.type === Tarjeta);
    assert.deepEqual(cajas.map(({ props }) => props?.className), ["mx-4 mt-8"], "la tarjeta no trae margenes");
  }
});

test("un enlace viejo con lat y lng sigue ensenando el podio de ese punto", async () => {
  assert.deepEqual(await abrir({}, { category: "c1", lat: "19.0500", lng: "-98.2100" }), { ensena: "el podio", desde: [19.05, -98.21], zona: "cerca de ti", reportes: 0 });
});

test("con las coordenadas por defecto en la URL (el enlace de la tira del inicio sin zona), /rankings dice que el podio es de Puebla centro", async () => {
  assert.deepEqual(await abrir({}, { category: "c1", lat: "19.0414", lng: "-98.2063" }), { ensena: "el podio", desde: [19.0414, -98.2063], zona: "Puebla centro", reportes: 0 });
});

test("una cookie de zona que no se puede leer deja el podio del punto por defecto, y tambien se dice de donde es", async () => {
  assert.deepEqual(await abrir({ vicino_location: "abc" }, { category: "c1" }), { ensena: "el podio", desde: [19.0414, -98.2063], zona: "Puebla centro", reportes: 0 });
});

test("mientras pide activar la ubicacion, /rankings no nombra ninguna zona: no hay podio", async () => {
  assert.deepEqual((await abrir({}, { category: "c1" })).zona, "sin zona");
});

test("si el entorno cambia las coordenadas por defecto, su podio no se nombra: la pagina no sabe como se llama ese punto", async () => {
  const entorno = { NEXT_PUBLIC_DEFAULT_COORDS_LAT: "20.5", NEXT_PUBLIC_DEFAULT_COORDS_LNG: "-99.25" };
  const antes = Object.fromEntries(Object.keys(entorno).map((clave) => [clave, process.env[clave]]));
  Object.assign(process.env, entorno);
  try {
    assert.deepEqual(await abrir({}, { category: "c1", lat: "20.5000", lng: "-99.2500" }), { ensena: "el podio", desde: [20.5, -99.25], zona: "sin zona", reportes: 0 });
    assert.deepEqual(await abrir({ vicino_location: "abc" }, { category: "c1" }), { ensena: "el podio", desde: [20.5, -99.25], zona: "sin zona", reportes: 0 });
  } finally {
    for (const [clave, valor] of Object.entries(antes)) {
      if (valor === undefined) delete process.env[clave];
      else process.env[clave] = valor;
    }
  }
});

const EN_SU_ZONA = { vicino_location: "19.072,-98.224" };

test("si ningún ranking se pudo leer, /rankings lo dice en vez de «Aún no hay ranking en tu zona»", async () => {
  const { ensena, reportes } = await abrir(EN_SU_ZONA, {}, { fallan: ["c1", "c2"] });
  assert.deepEqual([ensena, reportes], ["que no cargaron", 1]);
});

test("si falla justo el que pidió la persona, no se le enseña otro como si fuera ese", async () => {
  assert.equal((await abrir(EN_SU_ZONA, { category: "c2" }, { fallan: ["c2"] })).ensena, "que no cargaron");
});

test("si falla otro, el pedido se enseña y el fallo se reporta", async () => {
  const { ensena, reportes } = await abrir(EN_SU_ZONA, { category: "c1" }, { fallan: ["c2"] });
  assert.deepEqual([ensena, reportes], ["el podio", 1]);
});

test("la cabecera dice «cerca de ti» solo con zona propia, tambien sin ventas o si no cargo", async () => {
  for (const opciones of [{ fallan: ["c1", "c2"] }, { sinVentas: ["c1", "c2"] }]) {
    assert.equal((await abrir(EN_SU_ZONA, {}, opciones)).zona, "cerca de ti");
    assert.equal((await abrir({}, { lat: "19.0414", lng: "-98.2063" }, opciones)).zona, "Puebla centro");
    assert.equal((await abrir({}, {}, opciones)).zona, "sin zona");
  }
});

test("sin ventas en la zona sigue siendo un ranking vacío, no un fallo", async () => {
  const { ensena, reportes } = await abrir(EN_SU_ZONA, {}, { sinVentas: ["c1", "c2"] });
  assert.deepEqual([ensena, reportes], ["otra cosa", 0]);
});
