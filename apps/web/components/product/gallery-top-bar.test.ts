/**
 * «Compartir» en la ficha de una publicación siempre deja ver qué pasó. En la
 * computadora y en la app de Android no hay hoja para compartir: se copiaba el
 * enlace sin decirlo, y si la copia fallaba tampoco se decía.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente } from "../../lib/pruebas/pintar-cliente";

type Barra = typeof import("./gallery-top-bar");
type Opcion = { label: string; onSelect?: () => void };

const ENLACE = "https://vicino.test/ropa/playera";
const Hoja = () => null;
const falla = (nombre: string) => async () => { throw new DOMException("no", nombre); };

/** Toca «Compartir» en un aparato que trae solo eso, y devuelve lo copiado y lo que se avisa. */
async function compartir(aparato: { share?: () => Promise<void>; copiar?: () => Promise<void> }) {
  const copiado: string[] = [];
  const avisos: string[] = [];
  const pintor = pintorDeCliente();
  const { copiar } = aparato;
  const { GalleryTopBar } = await cargarReal<Barra>("components/product/gallery-top-bar.tsx", {
    stubs: {
      react: pintor.react,
      "next/navigation": { useRouter: () => ({}), useSearchParams: () => new URLSearchParams() },
      sonner: { toast: { success: (texto: string) => avisos.push(`bien: ${texto}`), error: (texto: string) => avisos.push(`mal: ${texto}`) } },
      "@/components/auth/muro-sesion": { useMuroSesion: () => ({ pedirSesion: () => true }) },
      "@/components/shared/publication-options-sheet": { PublicationOptionsSheet: Hoja },
    },
    aislarEntrada: { reales: [] },
    globales: {
      window: { location: new URL(`${ENLACE}?from=publication`) },
      navigator: {
        ...(aparato.share && { share: aparato.share }),
        ...(copiar && { clipboard: { writeText: async (texto: string) => { await copiar(); copiado.push(texto); } } }),
      },
    },
  });
  const barra = pintor.montar(GalleryTopBar, { productId: "p1", productTitle: "Playera", isFavorite: false, isOwner: false, estatus: "disponible" });
  const opciones = buscarElementos(barra.arbol(), Hoja)[0]?.props?.options as Opcion[];
  const opcion = opciones.find(({ label }) => label === "Compartir");
  assert.ok(opcion?.onSelect, "la hoja ofrece «Compartir»");
  opcion.onSelect();
  await new Promise((listo) => setTimeout(listo, 0));
  return { copiado, avisos };
}

const bien = async () => {};

test("sin hoja para compartir, copia el enlace y lo dice", async () => {
  assert.deepEqual(await compartir({ copiar: bien }), { copiado: [ENLACE], avisos: ["bien: Enlace copiado"] });
});

test("si no se puede copiar, lo dice", async () => {
  const mal = { copiado: [], avisos: ["mal: No se pudo copiar el enlace"] };
  assert.deepEqual(await compartir({ copiar: falla("NotAllowedError") }), mal);
  assert.deepEqual(await compartir({}), mal, "tampoco hay portapapeles");
});

test("quien cierra la hoja no se lleva una copia ni un aviso", async () => {
  assert.deepEqual(await compartir({ share: falla("AbortError"), copiar: bien }), { copiado: [], avisos: [] });
});

test("si la hoja falla, copia el enlace y lo dice", async () => {
  assert.deepEqual(await compartir({ share: falla("NotAllowedError"), copiar: bien }), { copiado: [ENLACE], avisos: ["bien: Enlace copiado"] });
});

test("con la hoja del teléfono no se copia nada", async () => {
  assert.deepEqual(await compartir({ share: bien, copiar: bien }), { copiado: [], avisos: [] });
});
