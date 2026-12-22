/**
 * «Mis ventas» del vendedor.
 *
 * Los fallos que esto vigila:
 *  - Una venta de varias piezas enseñaba su total como si fuera el precio de
 *    cada una: «$300 x3» por tres piezas de $100.
 *  - Si fallaba la lectura, decia «Sin ventas aún» a quien si tiene, o volvia a
 *    pedir reseñas ya dejadas.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type Fila, type RespuestaFalsa } from "../../../lib/pruebas/supabase-falso";

const VENDEDOR = { id: "00000000-0000-4000-8000-0000000000b1" };
const FALLO: RespuestaFalsa = {
  status: 500,
  body: { code: "57014", message: "canceling statement due to statement timeout", details: null, hint: null },
};

const venta = (cambios: Fila = {}): Fila => ({
  id: "v1", product_id: "p1", status: "completed", precio_acordado: 300, cantidad: 1,
  created_at: "2026-12-20T18:00:00Z", completed_at: "2026-12-20T19:00:00Z",
  products_services: { titulo: "Pan de prueba" }, buyer: null, ...cambios,
});

async function misVentas(ventas: Fila[], errores: Record<string, RespuestaFalsa> = {}): Promise<string> {
  const { cliente } = crearSupabaseFalso({ usuario: VENDEDOR, tablas: { sale_confirmations: ventas }, errores });
  const { default: Pagina } = await cargarReal<{ default: () => Promise<ReactElement> }>("app/seller/ventas/page.tsx", {
    stubs: {
      "next/navigation": { redirect: () => assert.fail("no deberia redirigir") },
      "next/link": { default: ({ children }: { children?: unknown }) => children },
      "@/lib/supabase/server": { createClient: async () => cliente },
    },
  });
  return renderToStaticMarkup(await Pagina());
}

test("una venta de varias piezas dice que es el total", async () => {
  const html = await misVentas([venta({ cantidad: 3 })]);
  assert.match(html, /\$300 total · 3 unidades/);
  assert.doesNotMatch(html, /x3/);
});

test("una venta de una pieza solo lleva su precio", async () => {
  const html = await misVentas([venta()]);
  assert.match(html, />\$300<\/span>/);
});

test("si no se pueden leer las ventas, no dice que no hay ninguna", async () => {
  await assert.rejects(misVentas([], { sale_confirmations: FALLO }), { code: "57014" });
  assert.match(await misVentas([]), /Sin ventas aún/);
});

test("si no se pueden leer las reseñas, no vuelve a pedirlas", async () => {
  await assert.rejects(misVentas([venta()], { reviews: FALLO }), { code: "57014" });
  assert.match(await misVentas([venta()]), /Evaluar/);
});
