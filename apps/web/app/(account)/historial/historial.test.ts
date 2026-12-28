/**
 * El historial de ventas y compras, de la consulta a la pantalla.
 *
 * Los fallos que esto vigila:
 *  - En «Mis compras», todo lo que ya no esta publicado se llamaba «Producto»:
 *    la base no enseña a terceros una publicacion en pausa. El titulo con que
 *    se cerro la venta va guardado en ella (terms_snapshot).
 *  - Una venta de varias piezas enseñaba su total como si fuera el precio de
 *    cada una.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal, espia } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type Fila } from "../../../lib/pruebas/supabase-falso";

const COMPRADOR = { id: "00000000-0000-4000-8000-0000000000a1" };

const compra = (cambios: Fila = {}): Fila => ({
  id: "v1", buyer_id: COMPRADOR.id, seller_id: "00000000-0000-4000-8000-0000000000b1",
  status: "completed", precio_acordado: 300, cantidad: 1, terms_snapshot: null,
  created_at: "2026-12-20T18:00:00Z", completed_at: "2026-12-20T19:00:00Z",
  products_services: { id: "p1", titulo: "Pan de hoy", imagen_principal: null }, buyer: null, seller: null, ...cambios,
});

async function abrir(ruta: string, fila: Fila, params: Record<string, string>): Promise<{ html: string; columnas: string[] }> {
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: COMPRADOR,
    tablas: { sale_confirmations: [fila], profiles: [{ nombre: "Vendedora de prueba" }] },
  });
  const { default: Pagina } = await cargarReal<{
    default: (props: { searchParams: Promise<Record<string, string>> }) => Promise<ReactElement>;
  }>(ruta, {
    stubs: {
      "next/navigation": {
        redirect: () => assert.fail("no deberia redirigir"),
        useRouter: () => ({ refresh: espia() }),
        useSearchParams: () => new URLSearchParams(params),
      },
      "next/link": { default: ({ children }: { children?: unknown }) => children },
      "@/lib/supabase/server": { createClient: async () => cliente },
      "./review-form": { ReviewForm: () => null },
    },
  });
  const html = renderToStaticMarkup(await Pagina({ searchParams: Promise.resolve(params) }));
  const lectura = peticiones.find(({ metodo, recurso }) => metodo === "GET" && recurso === "sale_confirmations");
  const columnas = new URL(lectura?.url ?? "https://sin-lectura.invalid").searchParams.get("select") ?? "";
  return { html, columnas: columnas.split(",") };
}

const misCompras = (fila: Fila) => abrir("app/(account)/historial/page.tsx", fila, { tab: "compras" });

const titulo = (html: string) => /<h3[^>]*>([^<]*)<\/h3>/.exec(html)?.[1];

test("una compra que ya no esta publicada conserva el titulo con que se cerro", async () => {
  const { html, columnas } = await misCompras(compra({ products_services: null, terms_snapshot: { title: "Pan de prueba", quantity: 1 } }));
  assert.equal(titulo(html), "Pan de prueba");
  assert.ok(columnas.includes("terms_snapshot"), "la consulta no pide el titulo guardado");
});

test("al reseñar una compra que ya no esta publicada, dice de cual se trata", async () => {
  const { html, columnas } = await abrir(
    "app/(account)/historial/review/page.tsx",
    compra({ products_services: null, terms_snapshot: { title: "Pan de prueba" } }),
    { sale: "v1", type: "buyer_to_seller" },
  );
  assert.match(html, /<strong>Pan de prueba<\/strong>/);
  assert.ok(columnas.includes("terms_snapshot"), "la consulta no pide el titulo guardado");
});

test("al reseñar una compra sin titulo guardado, no la llama «Producto»", async () => {
  const { html } = await abrir("app/(account)/historial/review/page.tsx", compra({ products_services: null }), { sale: "v1", type: "buyer_to_seller" });
  assert.match(html, /por <strong>una publicación que ya no está visible<\/strong>/);
});

test("si después le cambian el nombre, la compra conserva el que tenía, y su reseña también", async () => {
  const comprada = compra({ terms_snapshot: { title: "Pan de ayer" } });
  assert.equal(titulo((await misCompras(comprada)).html), "Pan de ayer");
  const { html } = await abrir("app/(account)/historial/review/page.tsx", comprada, { sale: "v1", type: "buyer_to_seller" });
  assert.match(html, /<strong>Pan de ayer<\/strong>/);
});

test("una compra de antes de guardar ese nombre enseña el de hoy", async () => {
  assert.equal(titulo((await misCompras(compra())).html), "Pan de hoy");
});

for (const [caso, terms_snapshot] of [["sin titulo guardado", null], ["con el titulo en blanco", { title: " " }], ["con otra forma", ["Pan"]]] as const) {
  test(`una compra que ya no esta publicada, ${caso}, dice por que no lleva nombre`, async () => {
    const { html } = await misCompras(compra({ products_services: null, terms_snapshot }));
    assert.equal(titulo(html), "Publicación que ya no está visible");
  });
}

test("una compra de varias piezas dice que es el total", async () => {
  const { html } = await misCompras(compra({ cantidad: 2 }));
  assert.match(html, /\$300 total · 2 unidades/);
  assert.doesNotMatch(html, /x2/);
  assert.match((await misCompras(compra())).html, />\$300<\/span>/);
});

const sinEtiquetas = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const conInsignias = async (seller: Fila) => misCompras(compra({ seller: { nombre: "Tienda de prueba", ...seller } }));

test("quien tiene la identidad aprobada lleva el sello, y de sus ventas no se afirma nada", async () => {
  const { html, columnas } = await conInsignias({ is_verified: true, trust_level: "verificado" });
  assert.match(html, /aria-label="Verificado"/);
  assert.doesNotMatch(sinEtiquetas(html), /Activo|verificado/i);
  assert.equal(columnas.filter((columna) => columna === "is_verified").length, 2, "la consulta pide la identidad de quien compra y de quien vende");
});

test("el nivel ganado con ventas se llama «Activo» y no lleva el sello", async () => {
  const { html } = await conInsignias({ is_verified: false, trust_level: "verificado" });
  assert.match(sinEtiquetas(html), /Activo/);
  assert.doesNotMatch(html, /verificado/i);
});

test("con sello y nivel se enseñan los dos; el nivel «Nuevo» no se anuncia", async () => {
  const { html } = await conInsignias({ is_verified: true, trust_level: "confiable" });
  assert.match(html, /aria-label="Verificado"/);
  assert.match(sinEtiquetas(html), /Confiable/);
  assert.doesNotMatch(sinEtiquetas((await conInsignias({ is_verified: false, trust_level: "nuevo" })).html), /Nuevo/);
});
