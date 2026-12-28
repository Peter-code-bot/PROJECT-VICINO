/**
 * En Inicio, lo más reciente sale repartido: no van más de dos seguidas de la misma cuenta, con
 * sesión o sin ella y con zona o sin zona. Al pedir más páginas no se repite ni se pierde ninguna.
 *
 * Corren el cargador de Inicio y la acción de «Más productos» reales, con supabase-js de verdad.
 * La base falsa ordena por fecha e id, y aplica el tope y el cursor de cada consulta.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { inspect } from "node:util";
import { cargarReal, sentryEspia } from "./pruebas/cargar-real";
import { crearSupabaseFalso, type Fila } from "./pruebas/supabase-falso";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const cuentaDeLetra = (letra: string) => `${letra.charCodeAt(0).toString(16).padStart(8, "0")}-0000-4000-9000-000000000000`;
/** La 1 es la más nueva. De tres en tres comparten la hora: ahí desempata el id. */
const fecha = (n: number) => new Date(Date.UTC(2026, 11, 22, 12) - Math.ceil(n / 3) * 60_000).toISOString();

interface Publicada { id: string; created_at: string; cuenta: string; metros: number }

/** Una por letra, de la más nueva a la más vieja: la letra es la cuenta. */
const publicadas = (cuentas: string): Publicada[] =>
  [...cuentas].map((letra, i) => ({ id: id(9999 - i), created_at: fecha(i + 1), cuenta: letra, metros: 5000 - i }));

/** Siete de `a`, siete de otras; así de largo como haga falta. */
const PORTADA = Array.from({ length: 58 }, (_, bloque) => (bloque % 2 === 0 ? "aaaaaaa" : "bcdebcd")).join("");

const CAIDA = { status: 500, body: { code: "XX000", message: "caída", details: null, hint: null } };

function base(cuentas: string, { usuario = null, zona = true, sinCuentas = false }: { usuario?: { id: string } | null; zona?: boolean; sinCuentas?: boolean } = {}) {
  const todas = publicadas(cuentas);
  const fila = ({ id, created_at, cuenta }: Publicada, conCuenta: boolean): Fila => ({
    id, titulo: id, precio: 10, imagen_principal: null, categoria: "comida", slug: id, precio_negociable: false, modo_precio: "precio", created_at,
    ...(conCuenta && { creador_id: cuentaDeLetra(cuenta) }),
    profiles: { nombre: "Tienda", trust_level: "nuevo", average_rating: 0, reviews_count: 0 }, product_categories: [],
  });
  const tras = (hora: string | undefined, ultima: string | undefined) => (p: Publicada) =>
    !hora || p.created_at < hora || (p.created_at === hora && p.id < ultima!);
  const { cliente } = crearSupabaseFalso({
    usuario,
    tablas: {
      profiles: [{ es_vendedor: false }],
      products_services: ({ searchParams }) => {
        const pide = (columna: string) => searchParams.get("select")?.includes(columna) ?? false;
        const ids = searchParams.get("id")?.slice("in.(".length, -1).split(",");
        if (ids) return todas.filter((p) => ids.includes(p.id)).map((p) => ({ id: p.id, ...(pide("creador_id") && { creador_id: cuentaDeLetra(p.cuenta) }), profiles: { is_verified: false } }));
        // Sin desempate en la consulta, las de la misma hora llegan al revés.
        const conDesempate = searchParams.get("order") === "created_at.desc,id.desc";
        const orden = conDesempate ? todas : todas.toSorted((x, y) => y.created_at.localeCompare(x.created_at) || x.id.localeCompare(y.id));
        const [, hora, ultima] = /created_at\.eq\.([^,]+),id\.lt\.([^)]+)\)/.exec(searchParams.get("or") ?? "") ?? [];
        return orden.filter(tras(hora, ultima)).map((p) => fila(p, pide("creador_id")));
      },
    },
    errores: sinCuentas ? { products_services: (url) => (url.searchParams.has("id") ? CAIDA : undefined) } : undefined,
    rpc: {
      search_nearby_products_v4: (cuerpo) => {
        const { sort_by_distance: porDistancia, result_limit, cursor_time, cursor_id } = cuerpo as { sort_by_distance?: boolean; result_limit: number; cursor_time?: string; cursor_id?: string };
        const orden = porDistancia ? todas.toSorted((x, y) => x.metros - y.metros) : todas;
        return { status: 200, body: orden.filter(tras(cursor_time, cursor_id)).slice(0, result_limit).map((p) => ({ ...fila(p, false), distance_meters: porDistancia ? p.metros : null })) };
      },
    },
  });
  const stubs = {
    "@sentry/nextjs": sentryEspia(),
    "next/headers": { headers: async () => new Headers(), cookies: async () => ({ get: (nombre: string) => (zona && nombre === "vicino_location" ? { value: "19.0437,-98.1987" } : undefined) }) },
    "@/lib/supabase/server": { createClient: async () => cliente },
    "@/lib/rate-limit": { enforce: async () => ({ ok: true }), getClientIp: () => "ip", readHeavyRateLimit: {}, paginaRateLimit: {} },
    "@/lib/university-data": { getViewerUniversity: async () => null, getUniversitySellerIds: async () => [] },
  };
  const letra = new Map(todas.map((p) => [p.id, p.cuenta]));
  return { cliente, usuario, zona, stubs, todas, letras: (lista: { id: string }[]) => lista.map((p) => letra.get(p.id)).join("") };
}

type Lista = { id: string; created_at: string }[];
type Valor = { all: Lista; categoryCarousels: [string, Lista][]; masProductosInitialCursor: string | null; cercaDeTiResultado: { products: Lista } };
type Pagina = { items: Lista; nextCursor: string | null; error?: string };

async function inicio({ cliente, usuario, stubs }: ReturnType<typeof base>): Promise<Valor> {
  const { getHomeSession } = await cargarReal<{ getHomeSession: (busqueda: object, contexto: object) => Promise<{ value: Valor }> }>("lib/home-session-data.ts", { stubs });
  return (await getHomeSession({ feed: "parati" }, { supabase: cliente, user: usuario })).value;
}

/** Baja hasta el final desde ese punto y devuelve cada página. */
async function bajar({ stubs, zona }: ReturnType<typeof base>, desde: string | null): Promise<Pagina[]> {
  const { getMoreFeedProducts } = await cargarReal<{ getMoreFeedProducts: (cursor: string, cuantas: number, lat?: number, lng?: number) => Promise<Pagina> }>("app/(marketplace)/actions.ts", { stubs });
  const paginas: Pagina[] = [];
  for (let cursor = desde; cursor; cursor = paginas.at(-1)!.nextCursor) {
    paginas.push(await getMoreFeedProducts(cursor, 30, ...(zona ? [19.0437, -98.1987] as const : [])));
    assert.equal(paginas.at(-1)!.error, undefined);
    assert.ok(paginas.length < 50, "las páginas no se acaban");
  }
  return paginas;
}

const TRES_SEGUIDAS = /(.)\1\1/;
const ids = (lista: Lista) => lista.map((p) => p.id);

for (const zona of [true, false]) {
  const donde = zona ? "con zona" : "sin zona";

  test(`${donde}: lo más reciente sale repartido, empieza por la más nueva y es igual con sesión que sin ella`, async () => {
    const sinSesion = base(PORTADA, { zona });
    const { all, masProductosInitialCursor } = await inicio(sinSesion);
    assert.doesNotMatch(sinSesion.letras(all.slice(0, 20)), TRES_SEGUIDAS);
    assert.equal(all[0]?.id, sinSesion.todas[0]?.id);
    assert.deepEqual(ids(all).toSorted(), ids(sinSesion.todas.slice(0, 150)).toSorted(), "siguen siendo las 150 más nuevas");
    assert.equal(masProductosInitialCursor, `${sinSesion.todas[149]!.created_at}|${sinSesion.todas[149]!.id}`, "se sigue desde la más vieja, vaya donde vaya");
    assert.deepEqual(ids((await inicio(base(PORTADA, { zona, usuario: { id: "yo" } }))).all), ids(all));
  });

  test(`${donde}: al pedir más páginas no se repite ni se pierde ninguna, ni se juntan tres al pasar de una a otra`, async () => {
    const publicado = base(PORTADA, { zona });
    const { all, masProductosInitialCursor } = await inicio(publicado);
    const paginas = await bajar(publicado, masProductosInitialCursor);
    assert.ok(paginas.length > 5);
    const masProductos = paginas.flatMap(({ items }) => items);
    assert.deepEqual([...ids(all), ...ids(masProductos)].toSorted(), ids(publicado.todas).toSorted());
    assert.doesNotMatch(publicado.letras(masProductos), TRES_SEGUIDAS);
  });

  test(`${donde}: las publicaciones llegan al teléfono como siempre, sin el id de quien publica`, async () => {
    const publicado = base(PORTADA, { zona });
    const valor = await inicio(publicado);
    const paginas = await bajar(publicado, valor.masProductosInitialCursor);
    // Con inspect y no con JSON, que enseña vacío un Map aunque a la pantalla viaje entero.
    const enviado = inspect([valor, paginas.map(({ items }) => items)], { depth: null, maxArrayLength: null, maxStringLength: null });
    assert.ok(enviado.includes(publicado.todas[0]!.id));
    assert.doesNotMatch(enviado, /creador_id/);
    for (const letra of "abcde") assert.ok(!enviado.includes(cuentaDeLetra(letra)));
  });
}

test("si solo publicó una cuenta, salen todas y en su orden", async () => {
  const publicado = base("a".repeat(40));
  assert.deepEqual(ids((await inicio(publicado)).all), ids(publicado.todas));
});

test("si no se pudo saber de quién es cada una, salen por fecha y completas", async () => {
  const publicado = base(PORTADA, { sinCuentas: true });
  const { all, masProductosInitialCursor } = await inicio(publicado);
  const masProductos = (await bajar(publicado, masProductosInitialCursor)).flatMap(({ items }) => items);
  assert.deepEqual([...ids(all), ...ids(masProductos)], ids(publicado.todas));
});

test("«Cerca de ti» y las filas de categoría siguen de lo más cercano a lo más lejano, aunque sean de la misma cuenta", async () => {
  const publicado = base("aaaaaabaaaaa");
  const { cercaDeTiResultado, categoryCarousels } = await inicio(publicado);
  const porCercania = ids(publicado.todas.toReversed());
  assert.deepEqual(ids(cercaDeTiResultado.products), porCercania);
  assert.deepEqual(categoryCarousels.map(([, lista]) => ids(lista)), [porCercania]);
});

test("sin zona, las filas de categoría siguen por fecha, aunque sean de la misma cuenta", async () => {
  const publicado = base("aaaaaabaaaaa", { zona: false });
  const { all, categoryCarousels } = await inicio(publicado);
  assert.notDeepEqual(ids(all), ids(publicado.todas), "lo reciente sí sale repartido");
  assert.deepEqual(categoryCarousels.map(([, lista]) => ids(lista)), [ids(publicado.todas)]);
});
