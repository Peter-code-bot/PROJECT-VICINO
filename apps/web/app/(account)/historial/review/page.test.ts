/**
 * Volver a una venta que ya se reseñó: la página regresaba al historial sin decir nada.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal, sentryEspia } from "../../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, errorNoEsUnaFila, type Fila, type RespuestaFalsa } from "../../../../lib/pruebas/supabase-falso";

const COMPRADOR = { id: "00000000-0000-4000-8000-0000000000a1" };
const VENTA = {
  id: "v1", buyer_id: COMPRADOR.id, seller_id: "00000000-0000-4000-8000-0000000000b1", product_id: "p1",
  status: "completed", terms_snapshot: null, products_services: { titulo: "Pan de prueba" },
};
const FOTO = "https://supabase-falso.invalid/storage/v1/object/public/review-media/a/v1/1-0.jpg";
const RESENA = { rating: 4, comentario: "Llegó a tiempo.\nMuy amable.", fotos: [FOTO], visible: true };

const DEL_HISTORIAL = { sale: "v1", type: "buyer_to_seller", tab: "compras", comprasPage: "2" };

async function abrir(
  resena?: Fila, params: Record<string, string> = DEL_HISTORIAL, usuario = COMPRADOR, perfil?: RespuestaFalsa, negocio: Fila = {},
) {
  const sentry = sentryEspia();
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario,
    errores: perfil ? { profiles: perfil } : {},
    tablas: { sale_confirmations: [VENTA], reviews: resena ? [resena] : [], profiles: [{ nombre: "Vendedora de prueba", ...negocio }] },
  });
  const { default: Pagina } = await cargarReal<{
    default: (props: { searchParams: Promise<Record<string, string>> }) => Promise<ReactElement>;
  }>("app/(account)/historial/review/page.tsx", {
    stubs: {
      "next/navigation": { redirect: (a: string) => { throw new Error(`redirige a ${a}`); } },
      "next/link": { default: ({ href, className, children }: { href: string; className: string; children: ReactNode }) => createElement("a", { href, className }, children) },
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@sentry/nextjs": sentry,
      "./review-form": {
        ReviewForm: ({ reviewType, returnHref, resenaGoogle }: Record<string, string | null>) =>
          `FORMULARIO ${reviewType} ${returnHref} GOOGLE=${resenaGoogle}`,
      },
    },
  });
  const html = renderToStaticMarkup(await Pagina({ searchParams: Promise.resolve(params) }));
  const lectura = new URL(peticiones.find(({ recurso }) => recurso === "reviews")!.url).searchParams;
  const columnas = new URL(peticiones.find(({ recurso }) => recurso === "profiles")!.url).searchParams.get("select") ?? "";
  return { html, lectura, columnas: columnas.split(","), reportes: sentry.captureException.llamadas.length };
}

const EN_GOOGLE = "https://g.page/r/ejemplo/review";

test("a quien compró se le pasa el enlace de reseñas de Google del negocio, solo si es de los que la app acepta", async () => {
  const pasa = async (negocio: Fila) => {
    const { html, columnas } = await abrir(undefined, DEL_HISTORIAL, COMPRADOR, undefined, negocio);
    assert.ok(columnas.includes("google_resenas_url"), columnas.join());
    return /GOOGLE=(\S+?)</.exec(html)?.[1];
  };
  assert.equal(await pasa({ es_vendedor: true, google_resenas_url: EN_GOOGLE }), EN_GOOGLE);
  for (const google_resenas_url of [null, "", "https://ejemplo.invalid/review", "javascript:alert(1)", "https://g.page/r/ejemplo"]) {
    assert.equal(await pasa({ es_vendedor: true, google_resenas_url }), "null", String(google_resenas_url));
  }
  assert.equal(await pasa({ es_vendedor: false, google_resenas_url: EN_GOOGLE }), "null", "como en su ficha, sin modo vendedor no hay enlaces");
});

test("a quien vendió no se le ofrece Google, aunque la otra persona también venda", async () => {
  const { html } = await abrir(undefined, { sale: "v1" }, { id: VENTA.seller_id }, undefined, { es_vendedor: true, google_resenas_url: EN_GOOGLE });
  assert.match(html, /FORMULARIO seller_to_buyer \S+ GOOGLE=null/);
});

test("si no se pudo leer el perfil, el formulario abre sin ofrecer Google", async () => {
  const { html } = await abrir(undefined, DEL_HISTORIAL, COMPRADOR, { status: 500, body: { code: "57014", message: "corte" } }, { es_vendedor: true, google_resenas_url: EN_GOOGLE });
  assert.match(html, /FORMULARIO \S+ \S+ GOOGLE=null/);
});

test("sin poder leer el nombre de la otra persona la reseña se escribe igual, y el fallo se reporta", async () => {
  for (const [perfil, reportes] of [
    [undefined, 0],
    // Su perfil ya no se puede ver: no es un fallo.
    [{ status: 406, body: errorNoEsUnaFila(0) }, 0],
    [{ status: 500, body: { code: "57014", message: "corte" } }, 1],
  ] as const) {
    const abierta = await abrir(undefined, DEL_HISTORIAL, COMPRADOR, perfil);
    assert.match(abierta.html, /FORMULARIO/);
    assert.equal(abierta.reportes, reportes);
  }
});

test("una venta ya reseñada enseña esa reseña, con estrellas, texto y fotos, y deja volver", async () => {
  const { html, lectura } = await abrir(RESENA);
  assert.match(html, /<h1[^>]*>Ya escribiste esta reseña<\/h1>/);
  assert.match(html, /aria-label="4 de 5 estrellas"/);
  assert.match(html, /whitespace-pre-wrap[^>]*>Llegó a tiempo\.\nMuy amable\.</);
  assert.ok(html.includes(`src="${FOTO}"`), html);
  assert.match(html, /<a href="\/historial\?[^"]*tab=compras[^"]*"[^>]*min-h-11[^>]*>.*Volver al historial<\/a>/);
  assert.doesNotMatch(html, /FORMULARIO|oculta|publicada/);
  assert.equal(lectura.get("reviewer_id"), `eq.${COMPRADOR.id}`, "solo se enseña la propia");
});

// También nace oculta la de una cuenta del equipo, sin que nadie la moderara.
test("si la reseña está oculta lo dice, sin decir quién la ocultó, y no la da por publicada", async () => {
  const { html } = await abrir({ ...RESENA, visible: false });
  assert.match(html, /Está oculta: solo tú la ves\./);
  assert.doesNotMatch(html, /moderaci/);
  assert.match(html, /Llegó a tiempo/);
  assert.doesNotMatch(html, /publicada/);
});

test("una reseña solo con estrellas no deja huecos de texto ni de fotos", async () => {
  for (const fotos of [null, []]) {
    const { html } = await abrir({ ...RESENA, comentario: null, fotos });
    assert.match(html, /4 de 5 estrellas/);
    assert.doesNotMatch(html, /<img|whitespace-pre-wrap/);
  }
});

test("una venta sin reseña abre el formulario", async () => {
  const { html } = await abrir();
  assert.match(html, /Dejar reseña<\/h1>/);
  assert.match(html, /FORMULARIO/);
});

// El aviso de «¡Venta completada!» les llega a las dos partes y no dice de qué lado va cada una.
for (const [quien, usuario, tipo, pestana] of [
  ["quien compró", COMPRADOR, "buyer_to_seller", "compras"],
  ["quien vendió", { id: VENTA.seller_id }, "seller_to_buyer", "ventas"],
] as const) {
  test(`desde el aviso, ${quien} califica a la otra persona y regresa a sus ${pestana}`, async () => {
    const { html, lectura } = await abrir(undefined, { sale: "v1" }, usuario);
    assert.ok(html.includes(`FORMULARIO ${tipo} /historial?tab=${pestana}`), html);
    assert.equal(lectura.get("review_type"), `eq.${tipo}`);
  });
}

test("un tipo inventado o el del otro lado regresan al historial", async () => {
  await assert.rejects(abrir(undefined, { sale: "v1", type: "otro" }), /redirige a \/historial\?tab=ventas/);
  await assert.rejects(abrir(undefined, { sale: "v1", type: "seller_to_buyer" }), /redirige a \/historial\?tab=ventas/);
});

test("desde el aviso, quien no es parte de la venta no la puede calificar", async () => {
  await assert.rejects(abrir(undefined, { sale: "v1" }, { id: "00000000-0000-4000-8000-0000000000c1" }), /redirige a \/historial/);
});
