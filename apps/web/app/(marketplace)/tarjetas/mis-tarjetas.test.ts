/** «Mis tarjetas» cuando la base no contesta: lo dice y deja reintentar, en vez de invitar a unirse a un programa. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { textoDe } from "../../../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso, type RespuestaFalsa } from "../../../lib/pruebas/supabase-falso";

async function abrir(respuesta: RespuestaFalsa) {
  const CatalogQueryState = () => null;
  const sentry = sentryEspia();
  const { cliente } = crearSupabaseFalso({ usuario: { id: "yo" }, rpc: { loyalty_mis_tarjetas: () => respuesta } });
  const { default: Pagina } = await cargarReal<{ default: () => Promise<unknown> }>("app/(marketplace)/tarjetas/page.tsx", {
    stubs: {
      "@sentry/nextjs": sentry,
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/components/shared/catalog-query-state": { CatalogQueryState },
    },
    aislarEntrada: { reales: ["@/lib/lealtad/datos", "@/lib/lealtad/esquemas", "@/lib/catalogo/estado-consulta"] },
  });
  const arbol = await Pagina();
  return {
    aviso: buscarElementos(arbol, CatalogQueryState)[0]?.props?.section,
    texto: textoDe(arbol),
    reportes: sentry.captureException.llamadas.length,
  };
}

test("un fallo se dice y se puede reintentar; sin tarjetas se explica cómo tener una", async () => {
  const caida = await abrir({ status: 500, body: { code: "57014", message: "corte" } });
  assert.deepEqual([caida.aviso, caida.reportes], ["tus tarjetas", 1]);
  assert.doesNotMatch(caida.texto, /Todavía no tienes tarjetas/);

  const vacia = await abrir({ status: 200, body: [] });
  assert.deepEqual([vacia.aviso, vacia.reportes], [undefined, 0]);
  assert.match(vacia.texto, /Todavía no tienes tarjetas/);
});
