/**
 * Lo que ve quien vende cuando la base no contesta.
 *
 * «Mis publicaciones», «Reseñas» y «Verificación» tomaban un fallo como «no
 * tienes nada». En verificación era peor: se ofrecía el formulario vacío a quien
 * ya había mandado sus documentos, y al enviarlo se abría otra solicitud.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { TEXTOS_LEGALES } from "@vicino/shared";
import { buscarElementos, cargarReal, sentryEspia } from "../../lib/pruebas/cargar-real";
import { textoDe } from "../../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso, type OpcionesSupabaseFalso } from "../../lib/pruebas/supabase-falso";
import { conTextosLegales } from "../../lib/pruebas/textos-legales";

type Errores = NonNullable<OpcionesSupabaseFalso["errores"]>;
/** Lo demás que encuentra la pantalla: filas en la base y módulos de prueba. */
interface Entorno { tablas?: OpcionesSupabaseFalso["tablas"]; rpc?: OpcionesSupabaseFalso["rpc"]; stubs?: Record<string, object> }

const CAIDA = { status: 500, body: { code: "57014", message: "canceling statement due to statement timeout", details: null, hint: null } };
const CatalogQueryState = () => null;
const Contenido = () => null;

/** Abre esa pantalla y cuenta que enseña: el aviso, lo que diga, y si llega a montar su contenido. */
async function abrir(archivo: string, contenido: string, exporta: string, errores: Errores = {}, { tablas, rpc, stubs }: Entorno = {}) {
  const sentry = sentryEspia();
  const { cliente } = crearSupabaseFalso({
    usuario: { id: "10000000-0000-4000-8000-000000000001" },
    tablas,
    errores,
    rpc: { tiene_consentimiento_biometrico: () => ({ status: 200, body: true }), ...rpc },
  });
  const { default: Pagina } = await cargarReal<{ default: () => Promise<unknown> }>(archivo, {
    stubs: {
      ...stubs,
      "@sentry/nextjs": sentry,
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/components/shared/catalog-query-state": { CatalogQueryState },
      [contenido]: { [exporta]: Contenido },
    },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/catalogo/estado-consulta", "@/lib/lealtad/datos", "@/lib/legal/vigentes", "@/lib/precio/leer-unidades"] },
  });
  const arbol = await Pagina();
  return {
    aviso: buscarElementos(arbol, CatalogQueryState)[0]?.props?.section,
    texto: textoDe(arbol),
    seMonta: buscarElementos(arbol, Contenido).length > 0,
    avisoVersion: buscarElementos(arbol, Contenido)[0]?.props?.avisoVersion,
    reportado: sentry.captureException.llamadas.map(([, contexto]) => (contexto?.tags as { surface?: string }).surface),
  };
}

const publicaciones = (errores?: Errores) => abrir("app/seller/listings/page.tsx", "./listing-actions", "ListingActions", errores);
const resenas = (errores?: Errores) => abrir("app/seller/reviews/page.tsx", "./review-tabs", "ReviewTabs", errores);
const verificacion = (errores?: Errores, entorno?: Entorno) => abrir("app/seller/verificacion/page.tsx", "./verification-upload", "VerificationUpload", errores, entorno);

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

const programa = (errores?: Errores, respuesta: { status: number; body: unknown } = { status: 200, body: { program: null } }) =>
  abrir("app/seller/lealtad/editar/page.tsx", "./programa-form", "ProgramaForm", errores, { rpc: { loyalty_resumen_negocio: () => respuesta } });

test("«Editar programa»: si no se puede leer el que ya tiene, no se abre el formulario de crear", async () => {
  const caida = await programa({}, CAIDA);
  assert.deepEqual([caida.aviso, caida.seMonta], ["tu programa", false], "guardarlo vacío reemplaza el programa en uso");
  assert.doesNotMatch(caida.texto, /Crear programa/);
  assert.deepEqual(caida.reportado, ["seller_lealtad_editar"]);
});

test("«Editar programa»: sin poder leer cómo se llama el negocio tampoco se abre", async () => {
  const caida = await programa({ profiles: CAIDA });
  assert.deepEqual([caida.aviso, caida.seMonta, caida.reportado], ["tu programa", false, ["seller_lealtad_editar"]]);
});

test("«Editar programa»: quien de verdad no tiene, puede crear el suyo", async () => {
  const nueva = await programa();
  assert.deepEqual([nueva.aviso, nueva.seMonta, nueva.reportado], [undefined, true, []]);
  assert.match(nueva.texto, /Crear programa de lealtad/);
});

const lealtad = (errores?: Errores, respuesta: { status: number; body: unknown } = { status: 200, body: { program: null } }) =>
  abrir("app/seller/lealtad/page.tsx", "./estado-programa", "EstadoPrograma", errores, { rpc: { loyalty_resumen_negocio: () => respuesta } });

test("«Tarjeta de lealtad»: si no carga lo dice y se puede reintentar, sin ofrecer crear otro programa", async () => {
  const caida = await lealtad({}, CAIDA);
  assert.deepEqual([caida.aviso, caida.reportado], ["tu programa", ["seller_lealtad"]]);
  assert.doesNotMatch(caida.texto, /Crear mi programa/);

  // El nombre solo se enseña en la tarjeta de muestra: sin él, lo demás sigue sirviendo.
  assert.deepEqual((await lealtad({ profiles: CAIDA })).reportado, ["seller_lealtad"]);
  assert.deepEqual((await lealtad()).reportado, []);
});

test("«Verificación»: sin saber qué Aviso vale abre igual, con el que ya estaba publicado", async () => {
  const abierta = await verificacion({ legal_documents: CAIDA });
  assert.deepEqual([abierta.aviso, abierta.seMonta, abierta.avisoVersion], [undefined, true, TEXTOS_LEGALES.aviso[0].version]);
});

test("«Verificación»: el Aviso que se enseña y se acepta es el que vale según la base, ni el primero ni el último que trae la web", async () => {
  const abierta = await verificacion({}, {
    tablas: { legal_documents: [{ documento: "aviso", version: "8.4" }, { documento: "aviso", version: "8.3" }] },
    stubs: conTextosLegales({ terminos: ["7.1"], aviso: ["8.3", "8.4", "8.5"] }),
  });
  assert.deepEqual([abierta.aviso, abierta.seMonta, abierta.avisoVersion], [undefined, true, "8.4"]);
});

test("sin fallos, reseñas y verificación abren aunque no haya nada guardado", async () => {
  for (const abierta of [await resenas(), await verificacion()]) {
    assert.deepEqual([abierta.aviso, abierta.seMonta, abierta.reportado], [undefined, true, []]);
  }
});
