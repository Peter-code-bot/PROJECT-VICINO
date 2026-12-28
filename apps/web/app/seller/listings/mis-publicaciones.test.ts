/**
 * «Mis publicaciones» dice cuáles no se ven y cuántas se han vendido.
 *
 * Una publicación en pausa se distinguía solo por el dibujo de un ojo tachado: quien
 * vende podía tenerla escondida meses sin notarlo. Se carga la página real.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal, espia, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type Fila } from "../../../lib/pruebas/supabase-falso";

const publicacion = (cambios: Fila = {}): Fila => ({
  id: "p1", titulo: "Pan de prueba", precio: 50, modo_precio: "fijo", estatus: "disponible", categoria: "comida",
  slug: "pan", ventas_count: 0, created_at: "2026-12-20T18:00:00Z", product_categories: [], ...cambios,
});

/** Lo que la página le dice al menú de cada fila. */
const menus: Record<string, unknown>[] = [];

async function misPublicaciones(...filas: Fila[]): Promise<string> {
  const { cliente } = crearSupabaseFalso({ usuario: { id: "00000000-0000-4000-8000-0000000000b1" }, tablas: { products_services: filas } });
  const { default: Pagina } = await cargarReal<{ default: () => Promise<ReactElement> }>("app/seller/listings/page.tsx", {
    stubs: {
      "@sentry/nextjs": sentryEspia(),
      "next/navigation": { redirect: espia() },
      "@/lib/supabase/server": { createClient: async () => cliente },
      "./listing-actions": { ListingActions: (props: Record<string, unknown>) => { menus.push(props); return null; } },
    },
  });
  return renderToStaticMarkup(await Pagina());
}

test("la que no se ve lo dice con palabras", async () => {
  assert.match(await misPublicaciones(publicacion({ estatus: "pausado" })), />En pausa</);
  assert.match(await misPublicaciones(publicacion({ estatus: "agotado" })), />Agotada</);
  assert.match(await misPublicaciones(publicacion({ estatus: "borrador" })), />Borrador</);
  assert.doesNotMatch(await misPublicaciones(publicacion()), /En pausa|Agotada|Borrador/);
});

test("el menú sabe si es producto o servicio: un servicio no se agota", async () => {
  await misPublicaciones(publicacion({ tipo: "servicio" }));
  assert.equal(menus.at(-1)?.tipo, "servicio");
});

test("cuenta lo vendido, y sin ventas no enseña un cero", async () => {
  assert.match(await misPublicaciones(publicacion({ ventas_count: 1 })), /1 vendida</);
  assert.match(await misPublicaciones(publicacion({ ventas_count: 4 })), /4 vendidas</);
  assert.doesNotMatch(await misPublicaciones(publicacion()), /vendida/);
});
