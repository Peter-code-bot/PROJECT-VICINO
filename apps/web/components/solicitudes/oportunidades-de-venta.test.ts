/**
 * En Solicitudes, la fila «Oportunidades de venta» va antes que las demás y cada tarjeta dice «Ofrecer».
 * A quien vende se le aparta su lugar desde el principio; si falló, deja volver a intentar.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal } from "../../lib/pruebas/cargar-real";

const SOLICITUD = {
  id: "s1", title: "Busco playeras", description: null, budget_estimated: null, created_at: "2026-12-22T18:00:00Z",
  categories: [{ slug: "ropa", nombre: "Ropa" }], image_url: null, expires_at: "2027-01-22T18:00:00Z", distance_meters: 300,
  buyer_profile: { nombre: "Ana", avatar_url: null }, response_count: 0,
};
const navegacion = { usePathname: () => "/", useSearchParams: () => new URLSearchParams("feed=solicitudes"), useRouter: () => ({}) };
const Enlace = ({ href, children }: { href: string; children?: never }) => createElement("a", { href }, children);

async function pantalla(oportunidades: { requests: object[] | null; error: boolean; cargando?: boolean; reservada?: boolean }) {
  const { SolicitudesFeed } = await cargarReal<typeof import("./solicitudes-feed")>("components/solicitudes/solicitudes-feed.tsx", {
    stubs: {
      "next/navigation": navegacion,
      "@/components/auth/auth-link": { default: Enlace },
      "@/components/layout/session-data-provider": { useSessionUI: (_: string, inicial: unknown) => [inicial, () => {}] },
      "@/components/shared/filtro-categorias-drawer": { FiltroCategoriasDrawer: () => null },
      "@/hooks/use-oportunidades": { useOportunidades: () => ({ cargando: false, reservada: false, ...oportunidades, retry: () => {} }) },
      "@/hooks/use-request-page": { useRefreshSignal: () => {}, useRequestPage: () => ({ requests: [], loading: false, error: false, hasMore: false }) },
      "@/hooks/use-request-return-scroll": { useRequestReturnScroll: () => () => {} },
      glisse: { Button: () => null, SegmentedControl: () => null },
      "./create-request-drawer": { CreateRequestDrawer: () => null },
    },
  });
  return renderToStaticMarkup(createElement(SolicitudesFeed, { userLat: 19.04, userLng: -98.2, radiusMeters: 5000, userId: "yo" }));
}

test("lo que piden de lo que vende va primero, y cada una dice «Ofrecer» y abre la solicitud", async () => {
  const html = await pantalla({ requests: [SOLICITUD], error: false });
  assert.ok(html.indexOf("Oportunidades de venta") > 0 && html.indexOf("Oportunidades de venta") < html.indexOf("Recientes"));
  assert.match(html, /<a href="\/solicitudes\/s1\?returnTo=[^"]*">.*Busco playeras.*Ofrecer<\/span>.*<\/a>/);
});

test("sin nada que ofrecer, o sin saber si vende, la fila no sale", async () => {
  for (const requests of [[], null]) {
    assert.doesNotMatch(await pantalla({ requests, error: false }), /Oportunidades de venta|Ofrecer/);
  }
});

/** Solo la fila de oportunidades. */
const fila = (html: string) => /<section data-request-row="oportunidades">.*?<\/section>/.exec(html)?.[0] ?? "";

test("a quien vende se le aparta el lugar mientras carga, y si no hay nada se cierra: no deja un hueco", async () => {
  const cargando = fila(await pantalla({ requests: null, error: false, cargando: true, reservada: true }));
  assert.match(cargando, /Oportunidades de venta.*aria-label="Cargando solicitudes"/);
  // El botón «Ofrecer» las hace más altas que las de las otras filas.
  const alto = /min-h-\[calc\(12\.275rem\+var\(--tarjeta-en-fila\)\)\]/;
  assert.match(cargando, alto);
  const vacia = fila(await pantalla({ requests: [], error: false, reservada: true }));
  assert.match(vacia, /Por ahora nadie cerca de ti pide lo que vendes\./);
  assert.doesNotMatch(vacia, alto);
  assert.match(vacia, /transition-\[min-height\][^"]*min-h-0/, "poco a poco, no de golpe");
  assert.match(fila(await pantalla({ requests: [SOLICITUD], error: false })), alto);
});

test("al reintentar enseña que carga, no el fallo anterior", async () => {
  const html = fila(await pantalla({ requests: null, error: true, cargando: true }));
  assert.match(html, /Cargando solicitudes/);
  assert.doesNotMatch(html, /No pudimos cargar/);
});

test("si solo se enseñan 12, lo dice", async () => {
  const varias = (cuantas: number) => Array.from({ length: cuantas }, (_, n) => ({ ...SOLICITUD, id: `s${n}` }));
  assert.match(fila(await pantalla({ requests: varias(12), error: false })), /Las 12 más nuevas/);
  assert.doesNotMatch(fila(await pantalla({ requests: varias(11), error: false })), /más nuevas/);
});

test("si falló, lo dice y deja volver a intentar", async () => {
  assert.match(await pantalla({ requests: null, error: true }), /Oportunidades de venta.*No pudimos cargar las solicitudes.*Recientes/);
});
