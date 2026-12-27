/**
 * Lo que el panel le propone a quien vende.
 *
 * El resumen enseñaba puros ceros a quien aún no publica y ninguna pantalla vacía
 * decía qué hacer: «Mis publicaciones», «Ventas» y «Reseñas» solo avisaban de que
 * no había nada. Se cargan las páginas reales.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal, espia, sentryEspia } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente } from "../../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso } from "../../lib/pruebas/supabase-falso";

const VENDEDOR = { id: "00000000-0000-4000-8000-0000000000b1" };
const PERFIL = { trust_level: "nuevo", trust_points: 0, average_rating: 0, reviews_count: 0, total_sales: 0 };

/** Abre una página del panel con esas publicaciones (una por estatus) y devuelve lo que se ve. */
async function abrir(archivo: string, estatus: string[] = []): Promise<string> {
  const { cliente } = crearSupabaseFalso({
    usuario: VENDEDOR,
    tablas: {
      profiles: [PERFIL],
      products_services: (url) => {
        // Ninguna está en revisión: eso lo mira en-revision.test.ts.
        if (url.searchParams.get("is_hidden") === "eq.true") return [];
        const pedidos = (url.searchParams.get("estatus") ?? "").replace(/^(eq\.|in\.\()|\)$/g, "").split(",");
        return estatus.filter((uno) => pedidos.includes(uno)).map((uno, i) => ({ id: `${uno}-${i}` }));
      },
    },
  });
  const { default: Pagina } = await cargarReal<{ default: () => Promise<ReactElement> }>(archivo, {
    stubs: {
      "@sentry/nextjs": sentryEspia(),
      "next/headers": { cookies: async () => ({ get: () => undefined }) },
      "next/navigation": { redirect: espia(), useRouter: () => ({}) },
      "@/lib/supabase/server": { createClient: async () => cliente },
    },
  });
  return renderToStaticMarkup(await Pagina());
}

const resumen = (estatus: string[]) => abrir("app/seller/page.tsx", estatus);
const PUBLICAR = 'href="/vender?from=%2Fseller"';

test("sin publicaciones, el resumen invita a publicar y vuelve al panel", async () => {
  const html = await resumen([]);
  assert.match(html, /Publica lo que vendes/);
  assert.doesNotMatch(html, /todavía|primero/, "también la ve quien ya vendió y quitó sus publicaciones");
  assert.ok(html.includes(PUBLICAR));
  assert.doesNotMatch(html, /Compartir tienda/, "no se comparte una tienda vacía");
});

for (const estatus of ["pausado", "agotado", "borrador"]) {
  test(`si lo único que hay está ${estatus}, manda a verlo y no dice que la tienda está vacía`, async () => {
    const html = await resumen([estatus, estatus]);
    assert.match(html, /Ninguna de tus publicaciones está activa/);
    assert.match(html, /href="\/seller\/listings"/);
    assert.ok(!html.includes(PUBLICAR));
    assert.doesNotMatch(html, /vacía/);
  });
}

test("con una publicación propone otra y deja compartir la tienda", async () => {
  const html = await resumen(["disponible", "pausado"]);
  assert.match(html, /Publicar otra/);
  assert.ok(html.includes(PUBLICAR));
  assert.match(html, /Compartir tienda/);
});

test("la tienda solo enseña las activas, y así lo dice", async () => {
  const html = await resumen(["disponible", "disponible", "pausado"]);
  assert.match(html, /ahí están tus publicaciones activas/);
  assert.doesNotMatch(html, /todas tus publicaciones/);
});

test("con varias publicaciones solo queda compartir la tienda", async () => {
  const html = await resumen(["disponible", "disponible"]);
  assert.match(html, /Compartir tienda/);
  assert.ok(!html.includes(PUBLICAR));
});

test("las pantallas vacías dicen qué hacer", async () => {
  assert.match(await abrir("app/seller/listings/page.tsx"), /href="\/vender\?from=%2Fseller%2Flistings"[^>]*>Publicar</);
  const ventas = await abrir("app/seller/ventas/page.tsx");
  assert.match(ventas, /Confirmar venta/);
  assert.match(ventas, /href="\/chat"/);
});

test("«Reseñas» vacía explica de dónde salen", async () => {
  const { ReviewTabs } = await cargarReal<{ ReviewTabs: (props: Record<"received" | "given" | "pending", unknown[]>) => ReactElement }>("app/seller/reviews/review-tabs.tsx", {
    stubs: { "next/navigation": { useRouter: () => ({}) } },
  });
  const html = renderToStaticMarkup(createElement(ReviewTabs, { received: [], given: [], pending: [] }));
  assert.match(html, /Sin reseñas recibidas/);
  assert.match(html, /cuando confirmen una venta/);
});

const TIENDA = "https://vicinomarket.com/vendedor/00000000-0000-4000-8000-0000000000b1";

/** Toca «Compartir tienda» en un aparato así y cuenta qué pasó. */
async function compartir(aparato: { share?: () => Promise<void>; copiar?: () => Promise<void> }) {
  const pintor = pintorDeCliente();
  const avisos: string[] = [];
  const compartido: unknown[] = [];
  const copiado: string[] = [];
  const { share, copiar } = aparato;
  const { BotonCompartirTienda } = await cargarReal<{ BotonCompartirTienda: (props: { url: string }) => unknown }>(
    "app/seller/boton-compartir-tienda.tsx",
    {
      stubs: {
        react: pintor.react,
        sonner: { toast: { success: (texto: string) => avisos.push(`bien: ${texto}`), error: (texto: string) => avisos.push(`mal: ${texto}`) } },
      },
      globales: {
        navigator: {
          ...(share && { share: async (datos: unknown) => { await share(); compartido.push(datos); } }),
          clipboard: { writeText: async (texto: string) => { await copiar?.(); copiado.push(texto); } },
        },
      },
    },
  );
  await pintor.montar(BotonCompartirTienda, { url: TIENDA }).tocar("Compartir tienda");
  return { avisos, compartido, copiado };
}

const bien = async () => {};
const falla = (nombre: string) => async () => { throw new DOMException("no", nombre); };

test("compartir la tienda: abre la hoja del teléfono, y si no hay, copia el enlace", async () => {
  assert.deepEqual(await compartir({ share: bien }), { avisos: [], compartido: [{ title: "Mi tienda en VICINO", url: TIENDA }], copiado: [] });
  assert.deepEqual(await compartir({}), { avisos: ["bien: Enlace de tu tienda copiado"], compartido: [], copiado: [TIENDA] });
});

test("compartir la tienda: cerrar la hoja no copia nada, y si falla todo se dice", async () => {
  assert.deepEqual(await compartir({ share: falla("AbortError") }), { avisos: [], compartido: [], copiado: [] });
  assert.deepEqual(await compartir({ share: falla("NotAllowedError") }), { avisos: ["bien: Enlace de tu tienda copiado"], compartido: [], copiado: [TIENDA] });
  assert.deepEqual(await compartir({ copiar: falla("NotAllowedError") }), { avisos: ["mal: No pudimos copiar el enlace de tu tienda."], compartido: [], copiado: [] });
});
