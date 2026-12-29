/**
 * A dónde llevan los enlaces del inicio, y qué código baja cada pestaña.
 *
 * Con la zona vacía, la salida es cambiar de zona o de distancia: el mapa y el
 * buscador usan la misma ubicación, y ahí tampoco hay nada.
 *
 * Y «Para ti» bajaba el código de las otras tres pestañas, que casi nadie abre en
 * esa visita. Que siga aparte en la app compilada lo mira tests/primera-visita.spec.ts.
 */
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToPipeableStream, renderToStaticMarkup } from "react-dom/server";
import dynamic from "next/dist/shared/lib/app-dynamic";
import { buscarElementos, cargarReal } from "../../lib/pruebas/cargar-real";
import { conEfectos, pintorDeCliente } from "../../lib/pruebas/pintar-cliente";

const datos = {
  feed: "parati", user: { id: "u1" }, categoryCarousels: [], universityCarousels: [], all: [],
  showGeoEmptyState: true, feedResultado: { failure: null }, cercaDeTiResultado: { products: [], error: null },
};

/** Las pestañas que bajan aparte, para las pruebas que solo miran «Para ti». */
const SIN_PESTANAS = {
  "@/components/home/siguiendo-feed": {}, "@/components/home/guest-home-feeds": {},
  "@/components/solicitudes/solicitudes-feed": {}, "@/components/comunidades/comunidades-feed": {},
};

test("sin vendedores cerca, el aviso deja cambiar la zona o la distancia ahí mismo", async () => {
  let validRadius = 10_000;
  const { HomeSession } = await cargarReal<{ HomeSession: ComponentType<{ ranking: ReactNode }> }>("app/(marketplace)/home-session.tsx", {
    stubs: {
      ...SIN_PESTANAS,
      "next/navigation": { useSearchParams: () => new URLSearchParams() },
      "@/components/layout/session-data-provider": {
        SessionScroll: () => null,
        DataRetry: () => null,
        useLocationScope: () => null,
        useSessionData: () => ({ data: { ...datos, validRadius, fueraDeTuZona: { products: ["una"] } }, error: null, retry: () => undefined, updatedAt: 0 }),
      },
      "@/components/auth/auth-link": { default: (props: object) => createElement("a", props) },
      "@/components/home/fuera-de-tu-zona": { FueraDeTuZona: ({ resultado }: { resultado: { products: string[] } }) => createElement("ul", null, resultado.products) },
      "@/components/home/hoja-de-zona": { ElegirZona: ({ children }: { children: ReactNode }) => createElement("button", null, children) },
      "@/components/home/home-category-order": { HomeCategoryOrder: ({ empty }: { empty: ReactNode }) => empty },
    },
    aislarEntrada: { reales: ["react", "@/lib/geo/radius", "@vicino/shared", "@/lib/utils", "@/lib/session-scope", "@/lib/university", "@/lib/catalogo/estado-consulta"] },
  });
  const pintar = () => renderToStaticMarkup(createElement(HomeSession, { ranking: null }));
  const html = pintar();
  assert.match(html, /Elige otra zona o amplía la distancia/);
  assert.match(html, /<button>Cambiar zona o distancia<\/button>.*<ul>una<\/ul>/, "y debajo, lo más cercano fuera de ella");
  assert.doesNotMatch(html, /<a /, "ninguna otra salida lleva a la misma zona vacía");
  validRadius = 50_000;
  assert.match(pintar(), /Elige otra zona para ver más publicaciones/, "al máximo ya no se puede ampliar");
});

test("sin cuenta, lo primero bajo las pestañas dice qué es VICINO en un renglón; con cuenta no sale", async () => {
  const pintar = async (feed: string, userId: string, llego = true) => {
    const { HomeSession } = await cargarReal<{ HomeSession: ComponentType<{ ranking: ReactNode }> }>("app/(marketplace)/home-session.tsx", {
      stubs: {
        ...SIN_PESTANAS,
        "next/navigation": { useSearchParams: () => new URLSearchParams({ feed }) },
        "@/components/layout/session-data-provider": {
          SessionScroll: () => null,
          DataRetry: () => null,
          useLocationScope: () => null,
          useSessionData: () => ({ data: llego ? { ...datos, feed, user: userId ? { id: userId } : null } : null, error: null, retry: () => undefined, updatedAt: 0, userId }),
        },
        "@/components/home/home-tabs": { HomeTabs: () => createElement("nav") },
        "@/components/map/location-map-preview": { LocationMapPreview: () => createElement("img") },
      },
      aislarEntrada: { reales: ["react", "@vicino/shared", "@/lib/utils", "@/lib/session-scope", "@/lib/university", "@/lib/catalogo/estado-consulta"] },
    });
    return renderToStaticMarkup(createElement(HomeSession, { ranking: null }));
  };
  // El margen le devuelve a lo de abajo lo que ocupa el relleno: el primer producto baja un renglón (leading-5), no más.
  const renglon = /<nav><\/nav><p class="px-4 pt-2 -mb-2 [^"]*leading-5[^"]*">VICINO: compra, vende y conoce gente de tu zona<\/p>/;
  for (const feed of ["parati", "solicitudes", "comunidades"]) {
    assert.match(await pintar(feed, ""), renglon, feed);
    assert.doesNotMatch(await pintar(feed, "u1"), /conoce gente/, feed);
  }
  assert.match(await pintar("parati", "", false), renglon, "y no brinca al llegar los datos");
});

test("«Ver más» de «Recientes» abre el buscador en el mismo orden, por fecha", async () => {
  const { HomeSession } = await cargarReal<{ HomeSession: ComponentType<{ ranking: ReactNode }> }>("app/(marketplace)/home-session.tsx", {
    stubs: {
      ...SIN_PESTANAS,
      "next/navigation": { useSearchParams: () => new URLSearchParams() },
      "@/components/auth/auth-link": { default: (props: object) => createElement("a", props) },
      "@/components/layout/session-data-provider": {
        SessionScroll: () => null,
        DataRetry: () => null,
        useLocationScope: () => null,
        useSessionData: () => ({ data: datos, error: null, retry: () => undefined, updatedAt: 0 }),
      },
      "@/components/home/home-category-order": { HomeCategoryOrder: ({ recent }: { recent: ReactNode }) => recent },
    },
    aislarEntrada: { reales: ["react", "@vicino/shared", "@/lib/utils", "@/lib/session-scope", "@/lib/university", "@/lib/catalogo/estado-consulta"] },
  });
  const [, atributos = ""] = /<a ([^>]*)>Ver más/.exec(renderToStaticMarkup(createElement(HomeSession, { ranking: null }))) ?? [];
  assert.match(atributos, /href="\/buscar\?sort=newest"/);
});

test("el mapa se pide con la página cuando el servidor ya trae la zona, no desde la pantalla de espera", async () => {
  const vistos: Array<Record<string, unknown>> = [];
  const pintar = async (semilla?: object) => {
    const { HomeSession } = await cargarReal<{ HomeSession: ComponentType<{ ranking: ReactNode; seed?: object }> }>("app/(marketplace)/home-session.tsx", {
      stubs: {
        ...SIN_PESTANAS,
        "next/navigation": { useSearchParams: () => new URLSearchParams() },
        "@/components/layout/session-data-provider": {
          SessionScroll: () => null,
          DataRetry: () => null,
          useLocationScope: () => null,
          useSessionData: (_clave: string, seed?: { value: object }) => ({ data: seed?.value ?? null, error: null, retry: () => undefined, updatedAt: 0 }),
        },
        "@/components/auth/auth-link": { default: (props: object) => createElement("a", props) },
        "@/components/map/location-map-preview": { LocationMapPreview: (props: Record<string, unknown>) => { vistos.push(props); return null; } },
      },
      aislarEntrada: { reales: ["react", "@vicino/shared", "@/lib/utils", "@/lib/session-scope", "@/lib/university", "@/lib/catalogo/estado-consulta"] },
    });
    renderToStaticMarkup(createElement(HomeSession, { ranking: null, seed: semilla }));
  };
  await pintar();
  await pintar({ value: { ...datos, userLat: 19.043, userLng: -98.198 }, renderId: "r", key: "k" });
  assert.deepEqual(vistos.map(({ initialPosition, conLaPagina }) => ({ initialPosition, conLaPagina })), [
    { initialPosition: null, conLaPagina: false },
    { initialPosition: { lat: 19.043, lng: -98.198 }, conLaPagina: true },
  ]);
});

test("Comunidades sabe si Inicio se está volviendo a pedir", async () => {
  for (const pending of [false, true]) {
    const { HomeSession } = await cargarReal<{ HomeSession: ComponentType<{ ranking: ReactNode }> }>("app/(marketplace)/home-session.tsx", {
      stubs: {
        ...SIN_PESTANAS,
        "next/dynamic": { default: () => (props: { pidiendo?: boolean }) => createElement("i", null, String(props.pidiendo)) },
        "next/navigation": { useSearchParams: () => new URLSearchParams({ feed: "comunidades" }) },
        "@/components/layout/session-data-provider": {
          SessionScroll: () => null,
          DataRetry: () => null,
          useLocationScope: () => null,
          useSessionData: () => ({ data: { ...datos, feed: "comunidades" }, error: null, retry: () => undefined, updatedAt: 0, userId: "u1", pending }),
        },
      },
      aislarEntrada: { reales: ["react", "@vicino/shared", "@/lib/utils", "@/lib/session-scope", "@/lib/university", "@/lib/catalogo/estado-consulta"] },
    });
    assert.match(renderToStaticMarkup(createElement(HomeSession, { ranking: null })), new RegExp(`<i>${pending}</i>`));
  }
});

/** Las pestañas que bajan aparte, de mentira: se avisa de cada archivo que se pide. */
const pestanas = (bajar: (archivo: string) => ComponentType) => ({
  "@/components/home/siguiendo-feed": { get SiguiendoFeed() { return bajar("siguiendo"); } },
  "@/components/solicitudes/solicitudes-feed": { get SolicitudesFeed() { return bajar("solicitudes"); } },
  "@/components/comunidades/comunidades-feed": { get ComunidadesFeed() { return bajar("comunidades"); } },
  "@/components/home/guest-home-feeds": { get GuestRequestsFeed() { return bajar("sin cuenta"); }, GuestCommunitiesFeed: () => null },
});

/** Inicio como sale del servidor. `bajadas`: los archivos que se pidieron, en orden. */
async function inicio({ feed, conCuenta = true, zona }: { feed: string; conCuenta?: boolean; zona: string }) {
  const bajadas: string[] = [];
  const bajar = (archivo: string) => {
    bajadas.push(archivo);
    return function Pieza() { return createElement("p", null, archivo); };
  };
  const tocar = new Map<string, () => void>();
  const { HomeSession } = await cargarReal<{ HomeSession: ComponentType<{ ranking: ReactNode }> }>("app/(marketplace)/home-session.tsx", {
    stubs: {
      "next/dynamic": { default: dynamic },
      "next/navigation": { useSearchParams: () => new URLSearchParams({ feed }) },
      "@/components/layout/session-data-provider": {
        SessionScroll: () => null,
        DataRetry: () => null,
        useLocationScope: () => zona,
        useSessionData: () => ({ data: { ...datos, feed, user: conCuenta ? datos.user : null }, updatedAt: 0, userId: conCuenta ? "u1" : "" }),
      },
      "@/components/shared/haptic-link": {
        HapticLink: ({ href, onClick }: { href: string; onClick: () => void }) => { tocar.set(href, onClick); return null; },
      },
      "@/components/shared/loading-skeletons": { SkeletonRejilla: ({ etiqueta }: { etiqueta: string }) => createElement("p", null, etiqueta) },
      ...pestanas(bajar),
    },
    aislarEntrada: { reales: ["react", "@vicino/shared", "@/lib/utils", "@/lib/session-scope", "@/lib/comunidades/tipos", "@/components/home/home-tabs", "@/components/home/pestana-diferida"] },
  });
  /** Los textos que manda el servidor, en el orden en que salen. */
  const textos = await new Promise<string[]>((listo, falla) => {
    let html = "";
    const salida = new PassThrough().on("data", (parte) => { html += parte; }).on("end", () => listo([...html.matchAll(/<p>(.*?)<\/p>/g)].map(([, texto = ""]) => texto)));
    const { pipe } = renderToPipeableStream(createElement(HomeSession, { ranking: null }), { onShellReady: () => { pipe(salida); }, onError: falla });
  });
  return { bajadas, tocar, textos };
}

test("la pestaña que se abre directo ya viene en la página, sin esqueleto antes", async () => {
  for (const [feed, archivo] of [["following", "siguiendo"], ["solicitudes", "solicitudes"], ["comunidades", "comunidades"]] as const) {
    const { textos, bajadas } = await inicio({ feed, zona: "unhydrated" });
    assert.deepEqual([textos, bajadas], [[archivo], [archivo]]);
  }
  assert.deepEqual((await inicio({ feed: "solicitudes", conCuenta: false, zona: "unhydrated" })).textos, ["sin cuenta"]);
});

test("al cambiar de pestaña se ve el esqueleto mientras baja su código", async () => {
  assert.deepEqual((await inicio({ feed: "solicitudes", zona: "19.04,-98.2" })).textos, ["Cargando publicaciones", "solicitudes"]);
});

test("«Para ti» no pide el código de las otras, y tocar una pide solo el suyo", async () => {
  for (const conCuenta of [true, false]) {
    const { bajadas, tocar } = await inicio({ feed: "parati", conCuenta, zona: "unhydrated" });
    assert.deepEqual(bajadas, []);
    tocar.get("/")!();
    tocar.get("/?feed=solicitudes")!();
    await new Promise((listo) => setImmediate(listo));
    assert.deepEqual(bajadas, [conCuenta ? "solicitudes" : "sin cuenta"]);
  }
});

/** Inicio como lo llama React en el navegador, sin pintar lo de adentro. `sesion` se puede cambiar entre pintadas. */
async function enElNavegador(sesion: { feed: string; zona: string; llego: boolean }) {
  const pintor = pintorDeCliente();
  const { react, correr } = conEfectos(pintor.react);
  const [DelServidor, Espera] = [() => null, () => null];
  const bajadas: string[] = [];
  const { HomeSession } = await cargarReal<{ HomeSession: (props: { ranking: ReactNode }) => unknown }>("app/(marketplace)/home-session.tsx", {
    stubs: {
      ...pestanas((archivo) => { bajadas.push(archivo); return () => null; }),
      react: { ...react, Suspense: Espera },
      "next/dynamic": { default: () => () => null },
      "next/navigation": { useSearchParams: () => new URLSearchParams({ feed: sesion.feed }) },
      "@/components/home/pestana-diferida": { bajarPestana: (bajar: unknown) => bajar, PestanaDelServidor: DelServidor },
      "@/components/layout/session-data-provider": {
        SessionScroll: () => null,
        DataRetry: () => null,
        useLocationScope: () => sesion.zona,
        useSessionData: () => ({ data: sesion.llego ? { ...datos, feed: sesion.feed } : null, updatedAt: 7, userId: "u1" }),
      },
    },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/utils", "@/lib/session-scope", "@/lib/comunidades/tipos"] },
  });
  const pintada = pintor.montar(HomeSession, { ranking: null });
  const listas = (nodo: unknown) => buscarElementos(nodo, "div").filter(({ props }) => props?.["data-navigation-ready"]).length;
  /** De dónde sale la pestaña, y si la marca con que se mide cuándo se ve va en ella o en toda la página. */
  const ver = () => {
    const arbol = pintada.arbol();
    const [delHtml, conEspera] = [buscarElementos(arbol, DelServidor), buscarElementos(arbol, Espera)];
    const marca = listas([...delHtml, ...conEspera]) ? "en la pestaña" : listas(arbol) ? "en la página" : "sin marca";
    return `${delHtml.length ? "del HTML" : conEspera.length ? "con su código" : "de la página"}, ${marca}`;
  };
  /** Con la misma, React se queda enseñando la pestaña de antes hasta tener el código de la nueva. */
  const espera = () => buscarElementos(pintada.arbol(), Espera)[0]?.key;
  return { ver, espera, bajadas, correr: async () => { correr(); await new Promise((listo) => setImmediate(listo)); } };
}

test("al llegar desde otra pantalla, el código de la pestaña baja mientras llegan sus datos", async () => {
  for (const [feed, archivos] of [["solicitudes", ["solicitudes"]], ["parati", []]] as const) {
    const { ver, correr, bajadas } = await enElNavegador({ feed, zona: "19.04,-98.2", llego: false });
    assert.match(ver(), /sin marca/);
    await correr();
    assert.deepEqual(bajadas, archivos);
  }
});

test("lo que pintó el servidor solo se usa al abrir: al salir de la pestaña o cambiar de zona ya va con su código", async () => {
  for (const cambio of [{ feed: "parati" }, { llego: false }]) {
    const sesion = { feed: "comunidades", zona: "unhydrated", llego: true };
    const { ver } = await enElNavegador(sesion);
    assert.equal(ver(), "del HTML, en la pestaña");
    sesion.zona = "19.04,-98.2";
    assert.equal(ver(), "del HTML, en la pestaña", "saber la zona no es salir");
    Object.assign(sesion, cambio);
    assert.equal(ver(), "feed" in cambio ? "de la página, en la página" : "de la página, sin marca");
    Object.assign(sesion, { feed: "comunidades", llego: true });
    assert.equal(ver(), "con su código, en la pestaña");
  }
});

test("de una pestaña a otra la espera es nueva: la anterior se quita al tocar, no al llegar el código", async () => {
  const sesion = { feed: "following", zona: "19.04,-98.2", llego: true };
  const { espera } = await enElNavegador(sesion);
  const antes = espera();
  sesion.feed = "solicitudes";
  assert.notEqual(espera(), antes);
});
