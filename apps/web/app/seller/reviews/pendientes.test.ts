/**
 * «Reseñas» > Pendientes: a quien vende se le pide calificar una venta con el nombre con que
 * la vendió. Al cambiárselo a la publicación, la pestaña decía uno y «Evaluar» otro.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso, type Fila } from "../../../lib/pruebas/supabase-falso";

const PUBLICACION = "00000000-0000-4000-8000-0000000000c1";
const venta = (terms_snapshot: Fila | null, publicacion: Fila | null = { id: PUBLICACION, titulo: "Pan de prueba" }): Fila => ({
  id: "v1", product_id: PUBLICACION, terms_snapshot, products_services: publicacion, buyer: { nombre: "Lupe" },
});

/** Abre «Pendientes» con esa venta: lo que da la página, pintado con la pestaña de verdad. */
async function pendientes(fila: Fila) {
  const { cliente } = crearSupabaseFalso({
    usuario: { id: "10000000-0000-4000-8000-000000000001" },
    tablas: {
      // La base solo devuelve lo que se pide.
      sale_confirmations: (url) => {
        const pedidas = url.searchParams.get("select") ?? "";
        return [Object.fromEntries(Object.entries(fila).filter(([columna]) => pedidas.includes(columna)))];
      },
    },
  });
  const Pestanas = () => null;
  const { default: Pagina } = await cargarReal<{ default: () => Promise<unknown> }>("app/seller/reviews/page.tsx", {
    stubs: {
      "@sentry/nextjs": sentryEspia(),
      "@/lib/supabase/server": { createClient: async () => cliente },
      "./review-tabs": { ReviewTabs: Pestanas },
    },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/catalogo/estado-consulta"] },
  });
  const props = buscarElementos(await Pagina(), Pestanas)[0]?.props;
  assert.ok(props, "la página no llegó a pintar las pestañas");

  const Link = () => null;
  const pintor = pintorDeCliente();
  const { ReviewTabs } = await cargarReal<{ ReviewTabs: (props: object) => unknown }>("app/seller/reviews/review-tabs.tsx", {
    stubs: { react: pintor.react, "next/link": { default: Link } },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/utils", "@/lib/historial/titulo-acordado"] },
  });
  const pantalla = pintor.montar(ReviewTabs, props);
  await pantalla.tocar("Pendientes1");
  return { texto: textoDe(pantalla.arbol()), evaluar: buscarElementos(pantalla.arbol(), Link)[0]?.props?.href };
}

test("una venta por calificar lleva el nombre con que se vendió", async () => {
  assert.match((await pendientes(venta({ title: "Pan de ayer" }))).texto, /Pan de ayerComprador: Lupe/);
  assert.match((await pendientes(venta(null))).texto, /Pan de pruebaComprador: Lupe/);
});

test("si la publicación ya no está, la venta se sigue pudiendo calificar", async () => {
  const { texto, evaluar } = await pendientes(venta({ title: "Pan de ayer" }, null));
  assert.match(texto, /Pan de ayerComprador: Lupe/);
  assert.equal(evaluar, `/historial/review?sale=v1&type=seller_to_buyer&product=${PUBLICACION}`);
});
