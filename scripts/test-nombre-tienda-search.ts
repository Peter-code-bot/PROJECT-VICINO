/** Real SearchPage/ProductCard with local query projections; no Auth, HTTP or real accounts. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";
import path from "node:path";
import vm from "node:vm";

const root = path.resolve(__dirname, "..");
const web = path.join(root, "apps/web");
const requireWeb = createRequire(path.join(web, "package.json"));
const esbuild = requireWeb(requireWeb.resolve("esbuild", { paths: [requireWeb.resolve("tsx")] }));
const React = requireWeb("react");
const { renderToStaticMarkup } = requireWeb("react-dom/server");
const store = { nombre: "Marta Prueba", es_vendedor: true, seller_type: "business", nombre_negocio: "Zafiro", trust_level: "nuevo", average_rating: 0, reviews_count: 0 };
type Profile = Omit<typeof store, "nombre_negocio"> & { nombre_negocio: string | null };
type Params = { q?: string; category?: string; page?: string; tipo?: string; price_min?: string; price_max?: string; sort?: string; lat?: string; lng?: string; radio?: string };
type Call = { table: string; input?: Record<string, unknown>; select: string; filters: [string, unknown][] };

function fixture(profile: Profile) {
  const calls: Call[] = [];
  const products = Array.from({ length: 21 }, (_, index) => ({ id: `synthetic-${index}`, titulo: "Playera lisa", precio: 350, imagen_principal: null, categoria: "ropa", slug: `playera-${index}`, precio_negociable: false, modo_precio: "fijo", created_at: "2026-10-03T12:00:00Z", ventas_count: 0, product_categories: [] }));
  function query(table: string, input?: Record<string, unknown>) {
    const call: Call = { table, input, select: "", filters: [] };
    calls.push(call);
    const builder = {
      select(columns: string) { call.select = columns; return builder; },
      throwOnError() { return builder; },
      limit() { return builder; },
      eq(column: string, value: unknown) { call.filters.push([column, value]); return builder; },
      in(column: string, value: unknown) { call.filters.push([column, value]); return builder; },
      or(value: string) { call.filters.push(["or", value]); return builder; },
      order() { return builder; },
      maybeSingle() { return Promise.resolve({ data: { activo: true }, error: null }); },
      // The database filters and orders; from all of them it cuts the page it is asked for.
      single() {
        assert.equal(table, "buscar_publicaciones");
        const first = Number(input?.p_desde);
        return Promise.resolve({ data: { total: products.length, ids: products.slice(first, first + Number(input?.p_cuantas)).map(product => product.id) }, error: null });
      },
      then(resolve: (value: unknown) => unknown, reject?: (error: unknown) => unknown) {
        if (table !== "products_services") return Promise.resolve({ data: [], error: null }).then(resolve, reject);
        // Model PostgREST: omitted profile columns never reach the renderer.
        const columns = /profiles!inner\(([^)]+)\)/.exec(call.select)?.[1]?.split(",").map(column => column.trim()) ?? [];
        const projected = Object.fromEntries(Object.entries(profile).filter(([column]) => columns.includes(column)));
        const ids = call.filters.find(([column]) => column === "id")?.[1] as string[];
        const rows = products.filter(product => ids.includes(product.id)).map(product => ({ ...product, profiles: projected }));
        return Promise.resolve({ data: rows, error: null }).then(resolve, reject);
      },
    };
    return builder;
  }
  return { calls, client: { from: (table: string) => query(table), rpc: (name: string, input: Record<string, unknown>) => query(name, input) } };
}

const external = ["@/lib/supabase/server", "next/headers", "@/lib/session-auth", "@/lib/university-data", "./search-filters", "@sentry/nextjs", "@/hooks/use-favorite", "next/link", "next/image"];
const bundled = esbuild.build({ entryPoints: [path.join(web, "app/(marketplace)/buscar/page.tsx")], bundle: true, write: false, platform: "node", format: "cjs", jsx: "automatic", tsconfig: path.join(web, "tsconfig.json"), packages: "external", external, logLevel: "silent" });

async function renderSearch(profile: Profile, params: Params = {}) {
  const f = fixture(profile);
  const anchor = ({ children, href, prefetch: _prefetch, ...props }: any) => React.createElement("a", { ...props, href }, children);
  const image = ({ fill: _fill, priority: _priority, ...props }: any) => React.createElement("img", props);
  const mocks: Record<string, unknown> = {
    "@/lib/supabase/server": { createClient: async () => f.client },
    "next/headers": { cookies: async () => ({ get: () => undefined }) },
    "@/lib/session-auth": { usuarioOInvitado: async () => ({ id: "synthetic-viewer" }) },
    "@/lib/university-data": { getViewerUniversity: async () => null, getUniversitySellerIds: async () => [] },
    "./search-filters": { SearchFilters: () => null },
    "@sentry/nextjs": { captureException: (error: unknown) => { throw new Error("Unexpected query failure", { cause: error }); } },
    "@/hooks/use-favorite": { useFavorite: () => ({ isFavorite: false, isPending: false, toggle() {} }) },
    "next/link": { __esModule: true, default: anchor },
    "next/image": { __esModule: true, default: image },
  };
  const module = { exports: {} as { default: (props: { searchParams: Promise<Params> }) => Promise<unknown> } };
  new vm.Script((await bundled).outputFiles[0].text).runInNewContext({ module, exports: module.exports, require: (name: string) => Object.hasOwn(mocks, name) ? mocks[name] : requireWeb(name), console, process, setTimeout, clearTimeout, URL, URLSearchParams, crypto });
  const html = renderToStaticMarkup(await module.exports.default({ searchParams: Promise.resolve(params) }));
  const searches = f.calls.filter(call => call.table === "buscar_publicaciones");
  const lookups = f.calls.filter(call => call.table === "products_services");
  assert.deepEqual([searches.length, lookups.length], [1, 1], "One search and one read of what it found");
  return {
    html,
    // As it travels: JSON leaves out what goes empty.
    asked: JSON.parse(JSON.stringify(searches[0]!.input)) as Record<string, unknown>,
    select: lookups[0]!.select,
    ids: lookups[0]!.filters.find(([column]) => column === "id")?.[1] as string[],
    category: f.calls.find(call => call.table === "categories"),
  };
}

test("SearchPage projects store identity into the real product cards", async () => {
  for (const [profile, expected] of [
    [store, "Zafiro"],
    [{ ...store, nombre_negocio: "Zafiro Nueva" }, "Zafiro Nueva"],
    [{ ...store, es_vendedor: false }, "Marta Prueba"],
    [{ ...store, seller_type: "casual" }, "Marta Prueba"],
    [{ ...store, nombre_negocio: null }, "Tienda"],
    [{ ...store, nombre_negocio: " \t\n " }, "Tienda"],
  ] as const) {
    const result = await renderSearch(profile);
    assert.ok(result.html.includes(expected), `Visible card must show ${expected}`);
    if (expected !== "Marta Prueba") assert.ok(!result.html.includes("Marta Prueba"));
    for (const column of ["es_vendedor", "seller_type", "nombre_negocio"]) assert.ok(result.select.includes(column));
    assert.equal(result.ids.length, 20);
  }
});

test("category/page/price/type filters remain intact after a store rename", async () => {
  const result = await renderSearch({ ...store, nombre_negocio: "Zafiro Nueva" }, { q: "Playera", category: "ropa", page: "2", tipo: "producto", price_min: "100", price_max: "2000", sort: "price_asc" });
  assert.ok(result.html.includes("Zafiro Nueva"));
  assert.ok(!result.html.includes("Marta Prueba"));
  assert.deepEqual(result.asked, { p_texto: "Playera", p_categoria: "ropa", p_tipo: "producto", p_precio_min: 100, p_precio_max: 2000, p_orden: "price_asc", p_desde: 20, p_cuantas: 20 });
  assert.equal(result.ids.join(), "synthetic-20");
  assert.ok(result.category?.filters.some(([column, value]) => column === "slug" && value === "ropa"));
  assert.match(result.html, /Página 2 de 2/);
});

test("nearby SearchPage preserves store identity and its location/filter contract", async () => {
  const result = await renderSearch(store, { q: "Playera", lat: "19.4326", lng: "-99.1332", radio: "5000", page: "2", tipo: "producto", price_min: "100", sort: "price_desc" });
  assert.ok(result.html.includes("Zafiro"));
  assert.ok(!result.html.includes("Marta Prueba"));
  assert.deepEqual(result.asked, { p_texto: "Playera", p_tipo: "producto", p_precio_min: 100, p_lat: 19.4326, p_lng: -99.1332, p_radio: 5000, p_orden: "price_desc", p_desde: 20, p_cuantas: 20 });
  assert.equal(result.ids.join(), "synthetic-20");
});
