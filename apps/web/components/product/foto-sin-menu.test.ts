/**
 * Las fotos de una publicacion se comportan igual en toda la app: al
 * mantenerlas pulsadas en el iPhone no sale el menu del sistema ni se
 * seleccionan o arrastran, y deslizar el carrusel o ampliar con dos dedos
 * sigue como estaba.
 *
 * Sin navegador no se puede mantener pulsada una foto. Aqui se pinta cada uno
 * de los cuatro sitios (tarjeta, carrusel, galeria y vista ampliada) y se
 * comprueba lo que llega al HTML: la clase `foto-sin-menu` en la caja de la
 * foto, que la foto no se ofrece para arrastrar y que la regla de
 * globals.css dice lo que tiene que decir y nada que toque el deslizamiento.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { WEB, cargarReal, type OpcionesCarga } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente } from "../../lib/pruebas/pintar-cliente";

const FOTO = "https://fotos.test/pozol.jpg";
const OTRA = "https://fotos.test/tamal.jpg";
const VIDEO = "https://fotos.test/clip.mp4";
const CLASE = "foto-sin-menu";

const Imagen = () => null;

interface Elemento {
  type: unknown;
  props: Record<string, unknown>;
}
const esElemento = (nodo: unknown): nodo is Elemento => typeof nodo === "object" && nodo !== null && "type" in nodo && "props" in nodo;
const esHoja = (tipo: { name: string }) => (tipo as unknown) === Imagen || tipo.name.startsWith("Vacio(");

/** El arbol con los componentes del propio archivo ya pintados; la imagen y los vacios se quedan como hojas. */
function expandir(nodo: unknown): unknown {
  if (Array.isArray(nodo)) return nodo.map(expandir);
  if (!esElemento(nodo)) return nodo;
  if (typeof nodo.type === "function" && !esHoja(nodo.type)) return expandir(nodo.type(nodo.props));
  return { ...nodo, props: { ...nodo.props, children: expandir(nodo.props.children) } };
}

/** Cada elemento del arbol junto con sus antepasados, del mas cercano al mas lejano. */
function recorrer(nodo: unknown, antepasados: Elemento[] = []): Array<{ elemento: Elemento; antepasados: Elemento[] }> {
  if (Array.isArray(nodo)) return nodo.flatMap((hijo) => recorrer(hijo, antepasados));
  if (!esElemento(nodo)) return [];
  return [{ elemento: nodo, antepasados }, ...recorrer(nodo.props.children, [nodo, ...antepasados])];
}

const clases = (elemento: Elemento) => String(elemento.props.className ?? "").split(/\s+/);
const esFoto = (elemento: Elemento) => (elemento.type === "img" || elemento.type === Imagen) && typeof elemento.props.src === "string";

/** Las fotos que se pintan, cada una con la caja mas cercana que lleva la clase (o ella misma). */
function fotosCon(arbol: unknown) {
  return recorrer(arbol)
    .filter(({ elemento }) => esFoto(elemento))
    .map(({ elemento, antepasados }) => ({
      foto: elemento,
      caja: [elemento, ...antepasados].find((candidato) => clases(candidato).includes(CLASE)) ?? null,
      antepasados,
    }));
}

/** Arrastrar la foto no arranca: o la propia foto dice draggable=false, o su caja corta el dragstart. */
function arrastreCortado({ foto, caja }: { foto: Elemento; caja: Elemento | null }): boolean {
  if (foto.props.draggable === false) return true;
  const alArrastrar = caja?.props.onDragStart;
  if (typeof alArrastrar !== "function") return false;
  let cortado = false;
  alArrastrar({ preventDefault: () => { cortado = true; } });
  return cortado;
}

/** Nada de lo que rodea a la foto le quita al navegador el deslizamiento ni el zoom con dos dedos. */
function gestosIntactos({ foto, antepasados }: { foto: Elemento; antepasados: Elemento[] }): boolean {
  return [foto, ...antepasados].every((elemento) => {
    const estilo = (elemento.props.style ?? {}) as Record<string, unknown>;
    return !clases(elemento).some((clase) => /^touch-(none|pan|pinch)|^\[touch-action|^pointer-events-none$/.test(clase))
      && estilo.touchAction === undefined && estilo.pointerEvents === undefined;
  });
}

async function montar(archivo: string, exporta: string, props: Record<string, unknown>, stubs: Record<string, object> = {}, reales: string[] = []) {
  const pintor = pintorDeCliente();
  const opciones: OpcionesCarga = {
    stubs: { react: { ...pintor.react, useCallback: (f: unknown) => f, useMemo: (f: () => unknown) => f() }, "next/image": { default: Imagen }, ...stubs },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/utils", "@/lib/video-thumbnail", "@/components/product/foto-publicacion", ...reales] },
  };
  const modulo = await cargarReal<Record<string, (p: unknown) => unknown>>(archivo, opciones);
  const Componente = modulo[exporta];
  assert.ok(Componente, `${archivo} ya no exporta ${exporta}`);
  return pintor.montar((p: Record<string, unknown>) => expandir(Componente(p)), props);
}

function comprobar(donde: string, arbol: unknown, cuantas: number) {
  const fotos = fotosCon(arbol);
  assert.equal(fotos.length, cuantas, `${donde}: se esperaban ${cuantas} fotos y se pintan ${fotos.length}`);
  for (const foto of fotos) {
    assert.ok(foto.caja, `${donde}: la foto ${String(foto.foto.props.src)} no lleva la clase ${CLASE} ni esta dentro de una caja que la lleve`);
    assert.ok(arrastreCortado(foto), `${donde}: la foto ${String(foto.foto.props.src)} todavia se puede arrastrar`);
    assert.ok(gestosIntactos(foto), `${donde}: algo alrededor de la foto toca el deslizamiento o el zoom`);
  }
  return fotos;
}

const tarjeta = (imagen: string) => montar("components/product/product-card.tsx", "ProductCard", {
  id: "p1", titulo: "Pozol", slug: "pozol", categoria: "comida", imagen, precio: 40,
  vendedor: { nombre: "Ana", trust_level: "nuevo" }, rating: 0, reviewsCount: 0,
}, {
  "@/hooks/use-favorite": { useFavorite: () => ({ isFavorite: false, isPending: false, toggle: () => undefined }) },
  "@/hooks/use-visible-impression": { useVisibleImpression: () => undefined },
});

const carrusel = (images: string[]) => montar("components/product/product-gallery-carousel.tsx", "ProductGalleryCarousel", { images, title: "Pozol", productId: "p1" });

const galeria = (images: string[]) => montar("components/product/product-gallery.tsx", "ProductGallery", { images, title: "Pozol" }, {
  "next/navigation": { useRouter: () => ({ refresh: () => undefined }) },
  "@/hooks/use-body-scroll-lock": { useBodyScrollLock: () => undefined },
  "@/hooks/use-cerrar-con-escape": { useCerrarConEscape: () => undefined },
  "@/lib/supabase/client": { createClient: () => ({}) },
});

test("tarjeta: la foto no abre el menu del sistema ni se arrastra, y la tarjeta tampoco se arrastra como enlace", async () => {
  const pantalla = await tarjeta(FOTO);
  const [foto] = comprobar("tarjeta", pantalla.arbol(), 1);
  // La foto va dentro del enlace de la tarjeta: si el enlace se dejara arrastrar,
  // mantener pulsada la foto y mover el dedo levantaria la tarjeta entera.
  const enlace = foto!.antepasados.at(-1);
  assert.equal(enlace?.props.href, "/comida/pozol", "la prueba ya no reconoce el enlace de la tarjeta");
  assert.equal(enlace?.props.draggable, false, "la tarjeta todavia se puede arrastrar como enlace");
});

test("carrusel: ni la foto unica ni las diapositivas abren el menu o se arrastran, y el carrusel sigue deslizandose", async () => {
  comprobar("carrusel con una foto", (await carrusel([FOTO])).arbol(), 1);

  const arbol = (await carrusel([FOTO, OTRA, VIDEO])).arbol();
  comprobar("carrusel con varias", arbol, 2);
  const pista = recorrer(arbol).map(({ elemento }) => elemento).find((elemento) => clases(elemento).includes("snap-x"));
  assert.ok(pista, "la prueba ya no reconoce la pista del carrusel");
  assert.ok(clases(pista).includes("overflow-x-auto") && clases(pista).includes("snap-mandatory"), "el carrusel ya no se desliza con el dedo");
});

test("galeria: la foto unica y cada celda de la rejilla, incluida la miniatura de un video", async () => {
  comprobar("galeria con una foto", (await galeria([FOTO])).arbol(), 1);
  // La miniatura del video es otra foto (su _thumb.jpg): tambien cuenta.
  comprobar("galeria con varias", (await galeria([FOTO, OTRA, VIDEO])).arbol(), 3);
});

test("vista ampliada: la foto abierta a pantalla completa", async () => {
  const pantalla = await galeria([FOTO, OTRA]);
  const celda = recorrer(pantalla.arbol()).map(({ elemento }) => elemento)
    .find((elemento) => clases(elemento).includes("cursor-pointer") && typeof elemento.props.onClick === "function");
  assert.ok(celda, "la prueba ya no reconoce la celda que abre la vista ampliada");
  (celda.props.onClick as () => void)();

  const ampliadas = fotosCon(pantalla.arbol()).filter(({ antepasados }) => antepasados.some((a) => a.props.role === "dialog"));
  assert.equal(ampliadas.length, 1, "la vista ampliada tiene que pintar una foto");
  const ampliada = ampliadas[0]!;
  assert.equal(ampliada.foto.props.src, FOTO);
  assert.ok(ampliada.caja, `la foto ampliada no lleva la clase ${CLASE} ni esta dentro de una caja que la lleve`);
  assert.ok(arrastreCortado(ampliada), "la foto ampliada todavia se puede arrastrar");
  // Ampliar con dos dedos es el zoom de la pagina: nada aqui se lo quita.
  assert.ok(gestosIntactos(ampliada), "algo en la vista ampliada toca el zoom");
});

test("la regla de globals.css quita el menu, la seleccion y el arrastre, y no toca el deslizamiento ni el zoom", () => {
  const css = readFileSync(path.join(WEB, "app", "globals.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const reglas = [...css.matchAll(/([^{}]*\.foto-sin-menu[^{}]*)\{([^}]*)\}/g)].map(([, selector, cuerpo]) => ({ selector: selector!.trim(), cuerpo: cuerpo! }));
  assert.ok(reglas.length > 0, "globals.css no define .foto-sin-menu");

  const declaraciones = (cuerpo: string) => Object.fromEntries(cuerpo.split(";").map((d) => d.split(":").map((s) => s.trim())).filter((d) => d.length === 2));
  const caja = reglas.find(({ selector }) => selector.split(",").map((s) => s.trim()).includes(".foto-sin-menu"));
  assert.ok(caja, "falta la regla de la caja");
  const deCaja = declaraciones(caja.cuerpo);
  assert.equal(deCaja["-webkit-touch-callout"], "none", "el menu del sistema sigue saliendo");
  assert.equal(deCaja["user-select"], "none", "la foto se puede seleccionar");
  assert.equal(deCaja["-webkit-user-select"], "none", "la foto se puede seleccionar en el iPhone");

  const deFoto = reglas.find(({ selector }) => /\.foto-sin-menu img/.test(selector) && /img\.foto-sin-menu/.test(selector));
  assert.ok(deFoto, "falta la regla de la foto (dentro de la caja y con la clase puesta)");
  assert.equal(declaraciones(deFoto.cuerpo)["-webkit-user-drag"], "none", "la foto se puede arrastrar");

  for (const { selector, cuerpo } of reglas) {
    assert.doesNotMatch(cuerpo, /touch-action|pointer-events|overflow|overscroll/, `${selector} toca el deslizamiento o el zoom`);
  }
});
