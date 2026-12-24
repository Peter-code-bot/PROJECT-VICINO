/**
 * El aviso de recién publicada sale una sola vez: lo abre la marca que pone createProduct en la
 * dirección, y al abrirse la quita, así que recargar o volver atrás ya no lo repite.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal, sentryEspia } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso } from "../../lib/pruebas/supabase-falso";

type Aviso = typeof import("./aviso-recien-publicada");

const FICHA = "https://vicino.test/educacion/clases";
const Hoja = () => null;
const Link = () => null;
const BajarLaApp = () => null;

async function llegar(busqueda: string, seVe = true, enRevision = false) {
  const pintor = pintorDeCliente();
  const efectos: (() => unknown)[] = [];
  const compartidos: unknown[] = [];
  const avisos: string[] = [];
  const window = {
    location: new URL(FICHA + busqueda),
    history: { replaceState: (_estado: unknown, _titulo: string, url: string) => { window.location = new URL(url, FICHA); } },
  };
  const { AvisoRecienPublicada } = await cargarReal<Aviso>("components/product/aviso-recien-publicada.tsx", {
    stubs: {
      react: { ...pintor.react, useEffect: (efecto: () => unknown) => { efectos.push(efecto); } },
      "react-dom": { createPortal: (nodo: unknown) => nodo },
      "next/navigation": { useSearchParams: () => window.location.searchParams },
      "next/link": { default: Link },
      sonner: { toast: { success: (texto: string) => avisos.push(texto), error: (texto: string) => avisos.push(texto) } },
      "./bottom-sheet": { BottomSheet: Hoja },
      "@/components/shared/bajar-la-app": { BajarLaApp },
    },
    aislarEntrada: { reales: ["@/lib/navigation/compartir-enlace"] },
    globales: {
      window, document: { body: {} },
      navigator: { share: async (datos: unknown) => { compartidos.push(datos); } },
    },
  });
  const pintada = pintor.montar(AvisoRecienPublicada, { titulo: "Clases de piano", seVe, enRevision });
  const pintar = () => { pintada.arbol(); efectos.splice(0).forEach((efecto) => efecto()); return pintada.arbol(); };
  pintar();
  const hoja = () => { const props = buscarElementos(pintar(), Hoja)[0]?.props; return props?.open ? props : undefined; };
  return { pintada, hoja, avisos, compartidos, direccion: () => window.location.pathname + window.location.search };
}

test("al llegar de publicar lo dice, ofrece qué sigue y quita la marca", async () => {
  const { hoja, direccion, pintada, compartidos } = await llegar("?from=publication&nueva=1");
  assert.equal(hoja()?.title, "Tu publicación ya está en VICINO");
  // El regreso al perfil sigue leyendo `from`.
  assert.equal(direccion(), "/educacion/clases?from=publication");
  await pintada.tocar("Compartir");
  assert.deepEqual(compartidos, [{ title: "Clases de piano", url: FICHA }]);
  const [otra] = buscarElementos(hoja()?.children, Link);
  assert.equal(textoDe(otra), "Publicar otra");
  assert.equal(otra?.props?.href, "/vender?from=/perfil");
});

test("al terminar de publicar dice para qué sirve la app y dónde bajarla", async () => {
  for (const seVe of [true, false]) {
    const [bajar] = buscarElementos((await llegar("?from=publication&nueva=1", seVe)).hoja()?.children, BajarLaApp);
    assert.equal(bajar?.props?.texto, "Con la app te suena el teléfono cuando alguien te escribe.");
  }
});

test("se puede cerrar y no vuelve a salir", async () => {
  const { hoja } = await llegar("?from=publication&nueva=1");
  (hoja()?.onClose as () => void)();
  assert.equal(hoja(), undefined);
});

test("al recargar, al volver atrás y al terminar de editar no sale", async () => {
  assert.equal((await llegar("?from=publication")).hoja(), undefined);
  assert.equal((await llegar("")).hoja(), undefined);
});

test("si nadie más la ve, no dice que ya está ni ofrece compartirla", async () => {
  const { hoja, pintada } = await llegar("?from=publication&nueva=1", false);
  assert.equal(hoja()?.title, "Tu publicación no está visible");
  assert.match(textoDe(hoja()?.children), /Por ahora solo tú la ves\./);
  assert.deepEqual(pintada.botones(), []);
});

test("en revisión dice que se podrá compartir cuando se publique; en pausa no", async () => {
  const enRevision = await llegar("?from=publication&nueva=1", false, true);
  assert.match(textoDe(enRevision.hoja()?.children), /Podrás compartirla cuando se publique\./);
  assert.deepEqual(enRevision.pintada.botones(), []);
  const enPausa = await llegar("?from=publication&nueva=1", false);
  assert.doesNotMatch(textoDe(enPausa.hoja()?.children), /compartirla/);
});

test("la ficha solo se lo da a quien publicó, y le dice si se ve", async () => {
  const AvisoRecienPublicada = () => null;
  async function aviso(quien: string, publicacion: object) {
    const { cliente } = crearSupabaseFalso({
      usuario: { id: quien },
      tablas: { products_services: [{ id: "p1", creador_id: "v1", titulo: "Clases", slug: "clases", categoria: "educacion", tipo: "servicio", profiles: { id: "v1" }, product_categories: [], ...publicacion }] },
    });
    const { default: Pagina } = await cargarReal<{ default: (props: object) => Promise<unknown> }>("app/(marketplace)/[categoria]/[slug]/page.tsx", {
      stubs: {
        "@sentry/nextjs": sentryEspia(),
        "next/navigation": {},
        "@/lib/supabase/server": { createClient: async () => cliente },
        "@/lib/supabase/admin": { createAdminClient: () => ({}) },
        "@/lib/geo/ubicacion-publica-servidor": {
          leerUbicacionPublica: async () => ({ estado: "ok", ubicacion: { disponible: false, precision: "aproximada", revision: null, decimales: 2 } }),
        },
        "@/lib/reviews/read": { readSellerReviews: async () => ({ reviews: [], summary: null, own_local_review: null }) },
        "@/components/product/aviso-recien-publicada": { AvisoRecienPublicada },
      },
      aislarEntrada: {
        reales: [
          "react", "@vicino/shared", "@/lib/public-product", "@/lib/geo/ubicacion-publica",
          "@/lib/navigation/ruta-de-ficha", "@/lib/auth/acceso-invitado", "@/lib/og-image",
          "@/lib/comunidades/eventos/hora-puebla",
        ],
      },
    });
    const arbol = await Pagina({ params: Promise.resolve({ categoria: "educacion", slug: "clases" }) });
    return buscarElementos(arbol, AvisoRecienPublicada).map(({ props }) => props?.seVe);
  }
  assert.deepEqual(await aviso("v1", { estatus: "disponible", is_hidden: false }), [true]);
  assert.deepEqual(await aviso("v1", { estatus: "disponible", is_hidden: true }), [false]);
  assert.deepEqual(await aviso("v1", { estatus: "pausado", is_hidden: false }), [false]);
  assert.deepEqual(await aviso("u1", { estatus: "disponible", is_hidden: false }), []);
});
