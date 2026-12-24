/**
 * A dónde llevan los enlaces del inicio, y qué código baja cada pestaña.
 *
 * «Explorar mapa», el botón que sale cuando no hay vendedores cerca, abría el
 * buscador, que usa la misma ubicación y tampoco tenía resultados.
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
import { cargarReal } from "../../lib/pruebas/cargar-real";

const datos = {
  feed: "parati", user: { id: "u1" }, categoryCarousels: [], universityCarousels: [], all: [],
  showGeoEmptyState: true, feedResultado: { failure: null }, cercaDeTiResultado: { products: [], error: null },
};

/** Las pestañas que bajan aparte, para las pruebas que solo miran «Para ti». */
const SIN_PESTANAS = {
  "@/components/home/siguiendo-feed": {}, "@/components/home/guest-home-feeds": {},
  "@/components/solicitudes/solicitudes-feed": {}, "@/components/comunidades/comunidades-feed": {},
};

test("sin vendedores cerca, «Explorar mapa» lleva al mapa", async () => {
  const { HomeSession } = await cargarReal<{ HomeSession: ComponentType<{ ranking: ReactNode }> }>("app/(marketplace)/home-session.tsx", {
    stubs: {
      ...SIN_PESTANAS,
      "next/navigation": { useSearchParams: () => new URLSearchParams() },
      "@/components/layout/session-data-provider": {
        SessionScroll: () => null,
        DataRetry: () => null,
        useLocationScope: () => null,
        useSessionData: () => ({ data: datos, error: null, retry: () => undefined, updatedAt: 0 }),
      },
      "@/components/auth/auth-link": { default: (props: object) => createElement("a", props) },
      "@/components/home/home-category-order": { HomeCategoryOrder: ({ empty }: { empty: ReactNode }) => empty },
    },
    aislarEntrada: { reales: ["react", "@vicino/shared", "@/lib/utils", "@/lib/session-scope", "@/lib/university", "@/lib/catalogo/estado-consulta"] },
  });
  const [, atributos = ""] = /<a ([^>]*)>Explorar mapa/.exec(renderToStaticMarkup(createElement(HomeSession, { ranking: null }))) ?? [];
  assert.match(atributos, /href="\/mapa"/);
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

/** Inicio con las piezas de las pestañas de mentira. `bajadas`: los archivos que se pidieron, en orden. */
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
      "@/components/home/siguiendo-feed": { get SiguiendoFeed() { return bajar("siguiendo"); } },
      "@/components/solicitudes/solicitudes-feed": { get SolicitudesFeed() { return bajar("solicitudes"); } },
      "@/components/comunidades/comunidades-feed": { get ComunidadesFeed() { return bajar("comunidades"); } },
      "@/components/home/guest-home-feeds": { get GuestRequestsFeed() { return bajar("sin cuenta"); }, GuestCommunitiesFeed: () => null },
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
