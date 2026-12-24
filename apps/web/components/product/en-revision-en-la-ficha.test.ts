/**
 * En la ficha, quien publicó lee que su publicación (o su cuenta) está en revisión y que por
 * ahora solo la ve él. Nadie más recibe ni el aviso ni el dato. Se carga la página real.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buscarElementos, cargarReal, sentryEspia } from "../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type Fila, type OpcionesSupabaseFalso } from "../../lib/pruebas/supabase-falso";

const AVISO = "Está en revisión y por ahora solo tú la ves. Si crees que es un error, escríbenos.";
const EN_LA_FICHA = AVISO.replace("tú la ves. ", "tú la ves. Podrás compartir tu publicación cuando se publique. ");
const AvisoRecienPublicada = () => null;
const Detalle = () => null;

async function ficha(quien: string, publicacion: Fila, { cuenta = {}, ...opciones }: { cuenta?: Fila } & Partial<OpcionesSupabaseFalso> = {}) {
  const sentry = sentryEspia();
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: { id: quien },
    tablas: {
      products_services: [{ id: "p1", creador_id: "v1", titulo: "Clases", slug: "clases", categoria: "educacion", tipo: "servicio", estatus: "disponible", profiles: { id: "v1" }, product_categories: [], ...publicacion }],
      profiles: [{ is_hidden: false, ...cuenta }],
    },
    ...opciones,
  });
  // El aviso que pinta la página, para reconocerlo en su árbol y luego pintarlo de verdad.
  const { AvisoEnRevision } = await cargarReal<{ AvisoEnRevision: ComponentType<object> }>("components/shared/aviso-en-revision.tsx");
  const { default: Pagina } = await cargarReal<{ default: (props: object) => Promise<unknown> }>("app/(marketplace)/[categoria]/[slug]/page.tsx", {
    stubs: {
      "@sentry/nextjs": sentry,
      "next/navigation": {},
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/lib/supabase/admin": { createAdminClient: () => ({}) },
      "@/lib/geo/ubicacion-publica-servidor": {
        leerUbicacionPublica: async () => ({ estado: "ok", ubicacion: { disponible: false, precision: "aproximada", revision: null, decimales: 2 } }),
      },
      "@/lib/reviews/read": { readSellerReviews: async () => ({ reviews: [], summary: null, own_local_review: null }) },
      "@/components/product/aviso-recien-publicada": { AvisoRecienPublicada },
      "@/components/product/product-detail-mobile": { ProductDetailMobile: Detalle },
      "@/components/product/product-detail-desktop": { ProductDetailDesktop: Detalle },
      "@/components/shared/aviso-en-revision": { AvisoEnRevision },
    },
    aislarEntrada: {
      reales: [
        "react", "@vicino/shared", "@/lib/public-product", "@/lib/geo/ubicacion-publica", "@/lib/perfil/cuenta-en-revision",
        "@/lib/navigation/ruta-de-ficha", "@/lib/auth/acceso-invitado", "@/lib/og-image", "@/lib/comunidades/eventos/hora-puebla",
      ],
    },
  });
  const arbol = await Pagina({ params: Promise.resolve({ categoria: "educacion", slug: "clases" }) });
  const datos = buscarElementos(arbol, Detalle).map(({ props }) => JSON.stringify(props));
  assert.equal(datos.length, 2, "la página pinta el detalle de teléfono y el de computadora");
  return {
    avisos: buscarElementos(arbol, AvisoEnRevision).map(({ props }) =>
      renderToStaticMarkup(createElement(AvisoEnRevision, props)).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replace(/ \./g, ".").trim()),
    seVe: buscarElementos(arbol, AvisoRecienPublicada).map(({ props }) => props?.seVe),
    datos: datos.join(),
    sePuedeCompartir: buscarElementos(arbol, Detalle).map(({ props }) => props?.sePuedeCompartir),
    preguntaPorCuentas: peticiones.filter(({ recurso }) => recurso === "profiles").length,
    reportados: sentry.captureException.llamadas.length,
  };
}

test("a quien publicó, la ficha se lo dice una vez; el detalle no recibe el dato", async () => {
  const { avisos, datos, seVe, sePuedeCompartir } = await ficha("v1", { is_hidden: true });
  assert.deepEqual(avisos, [EN_LA_FICHA]);
  assert.deepEqual(sePuedeCompartir, [false, false]);
  assert.deepEqual(seVe, [false]);
  assert.doesNotMatch(datos, /is_hidden|en ?revisi/i);
});

test("con la cuenta entera en revisión se habla de la cuenta, una sola vez", async () => {
  for (const is_hidden of [false, true]) {
    const { avisos, datos, seVe } = await ficha("v1", { is_hidden }, { cuenta: { is_hidden: true } });
    assert.deepEqual(avisos, [`Tu cuenta ${EN_LA_FICHA}`]);
    assert.deepEqual(seVe, [false], "recién publicada, tampoco dice que ya está en VICINO");
    assert.doesNotMatch(datos, /is_hidden|en ?revisi/i);
  }
});

test("si se ve, no hay aviso; en pausa tampoco: eso ya lo dice su franja", async () => {
  assert.deepEqual((await ficha("v1", { is_hidden: false })).avisos, []);
  assert.deepEqual((await ficha("v1", { is_hidden: false })).sePuedeCompartir, [true, true]);
  assert.deepEqual((await ficha("v1", { is_hidden: false, estatus: "pausado" })).avisos, []);
});

test("a nadie más se le dice, aunque la base le deje abrirla, ni se pregunta por la cuenta de otra persona", async () => {
  const { avisos, datos, preguntaPorCuentas } = await ficha("moderacion", { is_hidden: true }, { cuenta: { is_hidden: true } });
  assert.deepEqual(avisos, []);
  assert.doesNotMatch(datos, /is_hidden|en ?revisi/i);
  assert.equal(preguntaPorCuentas, 0);
});

test("si no se puede leer la cuenta, la ficha abre igual y queda avisado", async () => {
  const caida = { status: 503, body: { code: "PGRST002", message: "sin base", details: null, hint: null } };
  const { avisos, reportados } = await ficha("v1", { is_hidden: true }, { errores: { profiles: caida } });
  assert.deepEqual(avisos, [EN_LA_FICHA]);
  assert.equal(reportados, 1);
});
