/**
 * «Compartir» en la ficha de una publicación siempre deja ver qué pasó. En la
 * computadora y en la app de Android no hay hoja para compartir: se copiaba el
 * enlace sin decirlo, y si la copia fallaba tampoco se decía.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, buscarPorProp, cargarReal } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente } from "../../lib/pruebas/pintar-cliente";

type Barra = typeof import("./gallery-top-bar");
type Opcion = { label: string; onSelect?: () => void };

const ENLACE = "https://vicino.test/ropa/playera";
const Hoja = () => null;
const falla = (nombre: string) => async () => { throw new DOMException("no", nombre); };

interface Aparato {
  share?: () => Promise<void>;
  copiar?: () => Promise<void>;
}

/** Toca «Compartir» en un aparato que trae solo eso, y devuelve lo copiado y lo que se avisa. */
async function compartir(aparato: Aparato) {
  const { copiado, avisos } = await tocar("Compartir", {}, aparato);
  return { copiado, avisos };
}

/** Abre las opciones de la ficha y toca una. Sin nombre, solo dice cuáles hay. */
async function tocar(nombre: string | null, ficha: Partial<Parameters<Barra["GalleryTopBar"]>[0]> = {}, aparato: Aparato = {}, contesta: () => Promise<unknown> = async () => ({ success: true })) {
  const copiado: string[] = [];
  const avisos: string[] = [];
  const estados: unknown[][] = [];
  const pintor = pintorDeCliente();
  const { copiar } = aparato;
  const { GalleryTopBar } = await cargarReal<Barra>("components/product/gallery-top-bar.tsx", {
    stubs: {
      react: pintor.react,
      "next/navigation": { useRouter: () => ({ refresh: () => undefined }), useSearchParams: () => new URLSearchParams() },
      "@/lib/navigation/volver-o-salir": { useVolverOSalir: () => () => estados.push(["vuelve o sale"]) },
      "@/app/(marketplace)/vender/actions": { toggleProductStatus: async (...datos: unknown[]) => { estados.push(datos); return contesta(); } },
      sonner: { toast: { success: (texto: string) => avisos.push(`bien: ${texto}`), error: (texto: string) => avisos.push(`mal: ${texto}`) } },
      "@/lib/avisar-error": { avisarError: (texto: string) => avisos.push(`mal: ${texto}`) },
      "@/components/auth/muro-sesion": { useMuroSesion: () => ({ pedirSesion: () => true }) },
      "@/components/shared/publication-options-sheet": { PublicationOptionsSheet: Hoja },
    },
    aislarEntrada: { reales: ["@/lib/publicaciones/agotada", "@/lib/sin-lanzar"] },
    globales: {
      window: { location: new URL(`${ENLACE}?from=publication`), alert: () => assert.fail("el aviso es el de la app, no el del navegador") },
      navigator: {
        ...(aparato.share && { share: aparato.share }),
        ...(copiar && { clipboard: { writeText: async (texto: string) => { await copiar(); copiado.push(texto); } } }),
      },
    },
  });
  const barra = pintor.montar(GalleryTopBar, { productId: "p1", productTitle: "Playera", isFavorite: false, isOwner: false, estatus: "disponible", tipo: "producto", ...ficha });
  const opciones = buscarElementos(barra.arbol(), Hoja)[0]?.props?.options as Opcion[];
  if (nombre !== null) {
    const opcion = opciones.find(({ label }) => label === nombre);
    assert.ok(opcion?.onSelect, `la hoja ofrece «${nombre}»`);
    opcion.onSelect();
    await new Promise((listo) => setTimeout(listo, 0));
  }
  return { copiado, avisos, estados, opciones: opciones.map(({ label }) => label), volver: buscarPorProp(barra.arbol(), "aria-label", "Volver")[0]?.onClick as () => void };
}

const bien = async () => {};

test("«Volver» siempre tiene a dónde ir", async () => {
  const { estados, volver } = await tocar(null);
  volver();
  assert.deepEqual(estados, [["vuelve o sale"]]);
});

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

test("quien vende marca su producto como agotado desde la ficha", async () => {
  const { estados, avisos } = await tocar("Marcar agotada", { isOwner: true });
  assert.deepEqual(estados, [["p1", "agotado"]]);
  assert.match(avisos[0] ?? "", /^bien: Agotada: nadie más la ve/);
});

test("una agotada se muestra: no ofrece ocultarla ni volver a agotarla", async () => {
  const { estados, opciones, avisos } = await tocar("Mostrar publicación", { isOwner: true, estatus: "agotado" });
  assert.deepEqual(estados, [["p1", "disponible"]]);
  assert.deepEqual(avisos, []);
  assert.ok(!opciones.includes("Ocultar publicación") && !opciones.includes("Marcar agotada"), opciones.join(", "));
});

test("si se corta la red no dice que falló, porque pudo quedar hecho; si dice que no, da el motivo", async () => {
  const cortada = await tocar("Marcar agotada", { isOwner: true }, {}, async () => { throw new TypeError("Failed to fetch"); });
  assert.equal(cortada.avisos.length, 1);
  assert.match(cortada.avisos[0] ?? "", /^mal: No sabemos si el cambio se hizo/);
  const negada = await tocar("Marcar agotada", { isOwner: true }, {}, async () => ({ error: "Esa publicación ya no está disponible." }));
  assert.deepEqual(negada.avisos, ["mal: Esa publicación ya no está disponible."]);
});

test("ni un servicio ni quien visita ven «Marcar agotada»", async () => {
  assert.ok((await tocar(null, { isOwner: true })).opciones.includes("Marcar agotada"), "su dueño, en un producto, sí");
  assert.ok(!(await tocar(null, { isOwner: true, tipo: "servicio" })).opciones.includes("Marcar agotada"));
  assert.ok(!(await tocar(null)).opciones.includes("Marcar agotada"));
});

test("con la hoja del teléfono no se copia nada", async () => {
  assert.deepEqual(await compartir({ share: bien, copiar: bien }), { copiado: [], avisos: [] });
});

test("en revisión no se ofrece compartirla ni su enlace: quien lo abriera no la vería", async () => {
  for (const isOwner of [true, false]) {
    const { opciones } = await tocar(null, { isOwner, sePuedeCompartir: false });
    assert.ok(opciones.length > 0);
    assert.deepEqual(opciones.filter((nombre) => /Compartir|Enlace/.test(nombre)), []);
  }
});
