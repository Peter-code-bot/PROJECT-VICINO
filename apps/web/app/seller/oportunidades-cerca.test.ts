/**
 * En «Te esperan», una fila con las solicitudes de su zona que piden algo de lo que vende. Es un añadido:
 * la página no la espera, y si falla o no hay ninguna el panel se ve igual que sin ella.
 */
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import type { ReactElement } from "react";
import { renderToPipeableStream, renderToStaticMarkup } from "react-dom/server";
import { cargarReal, espia, sentryEspia } from "../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type Fila, type Peticion, type RespuestaFalsa } from "../../lib/pruebas/supabase-falso";

const VENDEDOR = { id: "00000000-0000-4000-8000-0000000000b1" };
const PERFIL = { trust_level: "nuevo", trust_points: 0, average_rating: 0, reviews_count: 0, total_sales: 0, is_hidden: false };
const ZONA: Record<string, string> = { vicino_location: "19.04,-98.2", vicino_radius: "8000" };
const FEED = "rpc/feed_nearby_requests_v2";

const solicitudes = (cuantas: number): Fila[] => Array.from({ length: cuantas }, (_, i) => ({
  id: `s${i}`, buyer_id: "otra", title: `Solicitud ${i}`, created_at: "2026-12-20T18:00:00Z", categories: [{ slug: "ropa", nombre: "Ropa" }],
  buyer_profile: { nombre: "Ana" }, distance_meters: 300, response_count: 0,
}));

interface Caso { cerca?: number; galletas?: Record<string, string>; chats?: Fila[]; enRevision?: boolean; feed?: RespuestaFalsa; alPedir?: (peticion: Peticion) => undefined | Promise<undefined> }

async function panel({ cerca = 0, galletas = ZONA, chats = [], enRevision = false, feed, alPedir }: Caso) {
  const sentry = sentryEspia();
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: VENDEDOR, alPedir,
    tablas: { profiles: [{ ...PERFIL, is_hidden: enRevision }], chats, products_services: [{ product_categories: [{ categories: { slug: "ropa" } }] }] },
    rpc: { feed_nearby_requests_v2: () => feed ?? { status: 200, body: solicitudes(cerca) } },
  });
  const { default: Pagina } = await cargarReal<{ default: () => Promise<ReactElement> }>("app/seller/page.tsx", {
    stubs: {
      "@sentry/nextjs": sentry,
      "next/headers": { cookies: async () => ({ get: (nombre: string) => (galletas[nombre] ? { value: galletas[nombre] } : undefined) }) },
      "next/navigation": { redirect: espia(), useRouter: () => ({}) },
      "@/lib/supabase/server": { createClient: async () => cliente },
    },
  });
  const pagina = await Pagina();
  return {
    /** Lo que se ve sin esperar a la fila. */
    alAbrir: renderToStaticMarkup(pagina),
    /** Con `contestar`, como en el teléfono: la página ya se ve cuando el feed contesta, y lo que faltaba llega después. */
    completo: (contestar?: () => void) => new Promise<string>((listo, falla) => {
      let html = "";
      const salida = new PassThrough().on("data", (parte) => { html += parte; }).on("end", () => listo(html));
      const { pipe } = renderToPipeableStream(pagina, {
        onShellReady: () => { if (contestar) { pipe(salida); contestar(); } },
        onAllReady: () => { if (!contestar) pipe(salida); },
        onError: falla,
      });
    }),
    pedidas: () => peticiones.filter(({ recurso }) => recurso === FEED).map(({ cuerpo }) => cuerpo as Record<string, number>),
    reportes: () => sentry.captureException.llamadas.map(([, contexto]) => contexto),
  };
}

/** Lo que llegó después, puesto en el lugar que le guardaron, como hace el navegador. */
const armar = (html: string) => [...html.matchAll(/<div hidden id="S:(\w+)">(.*?)<\/div><script>/g)]
  .reduce((pagina, [, id, parte]) => pagina.replace(`<template id="B:${id}"></template>`, () => parte ?? ""), html);

/** Las filas del bloque, en orden: a dónde llevan y qué dicen. */
const filas = (html: string) => {
  const bloque = armar(html).split('id="te-esperan"')[1]?.split("</ul>")[0] ?? "";
  return [...bloque.matchAll(/href="([^"]+)".*?<span[^>]*>([^<]+)<\/span>/g)].map(([, href, texto]) => `${href} ${texto}`);
};

test("dice cuántas hay y lleva a Solicitudes", async () => {
  for (const [cerca, texto] of [
    [1, "Una solicitud cerca de ti pide algo de lo que vendes"],
    [3, "3 solicitudes cerca de ti piden algo de lo que vendes"],
    [30, "12 o más solicitudes cerca de ti piden algo de lo que vendes"],
  ] as const) {
    assert.deepEqual(filas(await (await panel({ cerca })).completo()), [`/?feed=solicitudes ${texto}`]);
  }
});

test("sale después de lo que ya espera respuesta", async () => {
  const { completo } = await panel({ cerca: 1, chats: [{ id: "c1" }] });
  assert.deepEqual(filas(await completo()).map((fila) => fila.split(" ")[0]), ["/chat", "/?feed=solicitudes"]);
});

test("cuando llega, lo que ya se veía no se vuelve a mandar: quien va con teclado no pierde su lugar", async () => {
  let contestar: (nada: undefined) => void = () => {};
  const yaSeVe = new Promise<undefined>((listo) => { contestar = listo; });
  const tienda = await panel({ cerca: 1, chats: [{ id: "c1" }], alPedir: ({ recurso }) => (recurso === FEED ? yaSeVe : undefined) });
  const html = await tienda.completo(() => { contestar(undefined); });
  assert.equal(html.split("Una conversación con mensajes nuevos").length - 1, 1);
  assert.deepEqual(filas(html), ["/chat Una conversación con mensajes nuevos", "/?feed=solicitudes Una solicitud cerca de ti pide algo de lo que vendes"]);
});

test("busca en la zona de la persona, con su radio", async () => {
  const tienda = await panel({ cerca: 1 });
  await tienda.completo();
  assert.deepEqual(tienda.pedidas().map(({ user_lat, user_lng, radius_meters }) => [user_lat, user_lng, radius_meters]), [[19.04, -98.2, 8000]]);
});

test("si no hay ninguna, o no se sabe su zona, el bloque no sale", async () => {
  assert.deepEqual(filas(await (await panel({ cerca: 0 })).completo()), []);
  const sinZona = await panel({ cerca: 3, galletas: {} });
  assert.deepEqual([filas(await sinZona.completo()), sinZona.pedidas(), sinZona.reportes()], [[], [], []]);
});

test("con la cuenta en revisión no sale: no podría ofertar", async () => {
  assert.deepEqual(filas(await (await panel({ cerca: 3, enRevision: true })).completo()), []);
});

test("si falla, se reporta y el panel sigue igual", async () => {
  const tienda = await panel({ chats: [{ id: "c1" }], feed: { status: 500, body: { code: "57014", message: "sintético", details: null, hint: null } } });
  const html = await tienda.completo();
  assert.deepEqual(filas(html), ["/chat Una conversación con mensajes nuevos"]);
  assert.doesNotMatch(html, /No pudimos cargar/);
  assert.deepEqual(tienda.reportes(), [{ level: "warning", tags: { surface: "seller-te-esperan", query: "oportunidades" } }]);
});

test("la página no las espera, y si tardan demasiado se queda sin ellas", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  // El feed no contesta nunca.
  const tienda = await panel({ chats: [{ id: "c1" }], alPedir: ({ recurso }) => (recurso === FEED ? new Promise(() => {}) : undefined) });
  assert.deepEqual(filas(tienda.alAbrir), ["/chat Una conversación con mensajes nuevos"]);
  assert.match(tienda.alAbrir, /Mes Actual/);
  t.mock.timers.tick(5_000);
  assert.deepEqual(filas(await tienda.completo()), ["/chat Una conversación con mensajes nuevos"]);
});
