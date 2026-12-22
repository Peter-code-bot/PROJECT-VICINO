/**
 * La tira del inicio y «Activar ubicación» ya no ponen la zona de la persona en
 * la URL de /rankings: cuentan con que la pagina la lee de la cookie. Aqui se
 * comprueba ese otro extremo, y que los enlaces viejos, que si llevan lat y
 * lng, siguen valiendo.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal } from "../../../lib/pruebas/cargar-real";

type Pagina = typeof import("./page");
interface Consulta { user_lat: number; user_lng: number }
interface Elemento { type: (props: object) => Promise<unknown>; props: object }

const CATEGORIA = { id: "c1", nombre: "Comida", slug: "comida" };
const VENDEDORES = [1, 2, 3, 4].map((rank) => ({ rank, seller_id: `v${rank}`, display_name: `Tienda ${rank}`, foto: null, composite_score: 100 - rank }));
const Tarjeta = () => null;
const Podio = () => null;

/** Lo que /rankings ensena con esas cookies y esa URL, y desde que punto pidio el ranking. */
async function abrir(galletas: Record<string, string>, url: Record<string, string>) {
  const consultas: Consulta[] = [];
  const { default: RankingsPage } = await cargarReal<Pagina>("app/(marketplace)/rankings/page.tsx", {
    stubs: {
      "next/headers": { cookies: async () => ({ get: (nombre: string) => (Object.hasOwn(galletas, nombre) ? { name: nombre, value: galletas[nombre] } : undefined) }) },
      "@/lib/rankings/queries": {
        currentPeriodInMexicoCity: () => "2026-12",
        getAvailablePeriods: async () => [{ period: "2026-12", is_frozen: false }],
        getCategories: async () => [CATEGORIA],
        getActiveCategoryIdsForPeriod: async () => [CATEGORIA.id],
        getRankingHiperlocal: async (consulta: Consulta) => { consultas.push(consulta); return VENDEDORES; },
      },
      "@/components/rankings/activate-location-card": { ActivateLocationCard: Tarjeta },
      "@/components/rankings/podio-ranking": { PodioRanking: Podio },
    },
    aislarEntrada: { reales: ["react", "@/lib/geo/radius"] },
  });
  // La pagina devuelve su contenido dentro de un Suspense, sin pintarlo.
  const contenido = (await RankingsPage({ searchParams: Promise.resolve(url) })).props.children as Elemento;
  const arbol = await contenido.type(contenido.props);
  const [consulta] = consultas;
  return {
    ensena: buscarElementos(arbol, Podio).length ? "el podio" : buscarElementos(arbol, Tarjeta).length ? "activar ubicacion" : "otra cosa",
    desde: consulta && [consulta.user_lat, consulta.user_lng],
  };
}

test("con la zona en la cookie y sin coordenadas en la URL, /rankings ensena el podio de esa zona", async () => {
  assert.deepEqual(await abrir({ vicino_location: "19.072,-98.224" }, { category: "c1" }), { ensena: "el podio", desde: [19.072, -98.224] });
});

test("sin zona y sin coordenadas en la URL, /rankings pide activar la ubicacion", async () => {
  assert.equal((await abrir({}, { category: "c1" })).ensena, "activar ubicacion");
});

test("un enlace viejo con lat y lng sigue ensenando el podio de ese punto", async () => {
  assert.deepEqual(await abrir({}, { category: "c1", lat: "19.0500", lng: "-98.2100" }), { ensena: "el podio", desde: [19.05, -98.21] });
});
