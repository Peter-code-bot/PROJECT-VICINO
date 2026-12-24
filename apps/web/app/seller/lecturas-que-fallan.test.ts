/**
 * Lo que ve quien vende cuando la base no contesta.
 *
 * «Mis publicaciones», «Reseñas» y «Verificación» tomaban un fallo como «no
 * tienes nada». En verificación era peor: se ofrecía el formulario vacío a quien
 * ya había mandado sus documentos, y al enviarlo se abría otra solicitud.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal, sentryEspia } from "../../lib/pruebas/cargar-real";
import { textoDe } from "../../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso, type OpcionesSupabaseFalso } from "../../lib/pruebas/supabase-falso";

type Errores = NonNullable<OpcionesSupabaseFalso["errores"]>;

const CAIDA = { status: 500, body: { code: "57014", message: "canceling statement due to statement timeout", details: null, hint: null } };
const CatalogQueryState = () => null;
const Contenido = () => null;

/** Abre esa pantalla y cuenta que enseña: el aviso, lo que diga, y si llega a montar su contenido. */
async function abrir(archivo: string, contenido: string, exporta: string, errores: Errores = {}) {
  const sentry = sentryEspia();
  const { cliente } = crearSupabaseFalso({
    usuario: { id: "10000000-0000-4000-8000-000000000001" },
    errores,
    rpc: { tiene_consentimiento_biometrico: () => ({ status: 200, body: true }) },
  });
  const { default: Pagina } = await cargarReal<{ default: () => Promise<unknown> }>(archivo, {
    stubs: {
      "@sentry/nextjs": sentry,
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/components/shared/catalog-query-state": { CatalogQueryState },
      [contenido]: { [exporta]: Contenido },
    },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/catalogo/estado-consulta", "@/lib/precio/leer-unidades"] },
  });
  const arbol = await Pagina();
  return {
    aviso: buscarElementos(arbol, CatalogQueryState)[0]?.props?.section,
    texto: textoDe(arbol),
    seMonta: buscarElementos(arbol, Contenido).length > 0,
    reportado: sentry.captureException.llamadas.map(([, contexto]) => (contexto?.tags as { surface?: string }).surface),
  };
}

const publicaciones = (errores?: Errores) => abrir("app/seller/listings/page.tsx", "./listing-actions", "ListingActions", errores);
const resenas = (errores?: Errores) => abrir("app/seller/reviews/page.tsx", "./review-tabs", "ReviewTabs", errores);
const verificacion = (errores?: Errores) => abrir("app/seller/verificacion/page.tsx", "./verification-upload", "VerificationUpload", errores);

test("«Mis publicaciones»: un fallo se dice, y sin publicaciones se sigue invitando a publicar", async () => {
  const caida = await publicaciones({ products_services: CAIDA });
  assert.equal(caida.aviso, "tus publicaciones");
  assert.doesNotMatch(caida.texto, /Sin publicaciones/);
  assert.deepEqual(caida.reportado, ["mis-publicaciones"]);

  const vacia = await publicaciones();
  assert.equal(vacia.aviso, undefined);
  assert.match(vacia.texto, /Sin publicaciones/);
  assert.deepEqual(vacia.reportado, []);
});

const LECTURAS_DE_RESENAS: Record<string, Errores> = {
  "las recibidas": { reviews: (url) => (url.searchParams.get("review_type") === "eq.buyer_to_seller" ? CAIDA : undefined) },
  "las dejadas": { reviews: (url) => (url.searchParams.get("select")?.startsWith("id,rating") && url.searchParams.has("reviewer_id") ? CAIDA : undefined) },
  "las ventas por calificar": { sale_confirmations: CAIDA },
  "las ventas ya calificadas": { reviews: (url) => (url.searchParams.get("select") === "sale_confirmation_id" ? CAIDA : undefined) },
};
for (const [cuales, errores] of Object.entries(LECTURAS_DE_RESENAS)) {
  test(`«Reseñas»: si no cargan ${cuales}, se dice en vez de contar cero`, async () => {
    const caida = await resenas(errores);
    assert.deepEqual([caida.aviso, caida.seMonta], ["tus reseñas", false]);
    assert.deepEqual(caida.reportado, ["resenas-de-quien-vende"]);
  });
}

for (const tabla of ["seller_verification", "trust_level_verification"]) {
  test(`«Verificación»: sin poder leer ${tabla} no se ofrece mandar los documentos otra vez`, async () => {
    const caida = await verificacion({ [tabla]: CAIDA });
    assert.deepEqual([caida.aviso, caida.seMonta], ["tu verificación", false]);
    assert.deepEqual(caida.reportado, ["verificacion-de-quien-vende"]);
  });
}

test("sin fallos, reseñas y verificación abren aunque no haya nada guardado", async () => {
  for (const abierta of [await resenas(), await verificacion()]) {
    assert.deepEqual([abierta.aviso, abierta.seMonta, abierta.reportado], [undefined, true, []]);
  }
});
