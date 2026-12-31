/**
 * Una foto que no carga dejaba en la ficha un cuadro roto. Aqui se hace fallar
 * la foto en cada sitio de las dos galerias (sola, en el carrusel, en la
 * cuadricula y ampliada) y se comprueba que dice que no esta disponible, sin
 * tocar a las demas.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe, type ComponentePintado } from "../../lib/pruebas/pintar-cliente";

const FOTO = "https://fotos.test/pozol.jpg";
const OTRA = "https://fotos.test/tamal.jpg";
const VIDEO = "https://fotos.test/clip.mp4";
const HUECO = "Foto no disponible";
/** La version pequena de FOTO que ya bajo la tarjeta tocada. */
const PEQUENA = "https://fotos.test/pozol-pequena.jpg";

const Imagen = () => null;

interface Elemento {
  type: unknown;
  props: Record<string, unknown>;
}
const esElemento = (nodo: unknown): nodo is Elemento => typeof nodo === "object" && nodo !== null && "type" in nodo && "props" in nodo;
const esHoja = (tipo: { name: string }) => (tipo as unknown) === Imagen || tipo.name.startsWith("Vacio(");

/** El arbol con los componentes hijos ya pintados, salvo la imagen y los vacios. */
function expandir(nodo: unknown): unknown {
  if (Array.isArray(nodo)) return nodo.map(expandir);
  if (!esElemento(nodo)) return nodo;
  if (typeof nodo.type === "function" && !esHoja(nodo.type)) return expandir(nodo.type(nodo.props));
  return { ...nodo, props: { ...nodo.props, children: expandir(nodo.props.children) } };
}

function elementos(nodo: unknown): Elemento[] {
  if (Array.isArray(nodo)) return nodo.flatMap(elementos);
  if (!esElemento(nodo)) return [];
  return [nodo, ...elementos(nodo.props.children)];
}

const clases = (elemento: Elemento) => String(elemento.props.className ?? "").split(/\s+/);
const fotos = (nodo: unknown) => elementos(nodo).filter(({ type, props }) => (type === Imagen || type === "img") && typeof props.src === "string");
const direcciones = (nodo: unknown) => fotos(nodo).map(({ props }) => props.src);
const huecos = (nodo: unknown) => textoDe(nodo).split(HUECO).length - 1;

async function montar(archivo: string, exporta: string, images: string[], vista: string | null = null): Promise<ComponentePintado> {
  const pintor = pintorDeCliente();
  const modulo = await cargarReal<Record<string, (p: unknown) => unknown>>(archivo, {
    stubs: {
      react: { ...pintor.react, useCallback: (f: unknown) => f },
      "next/image": { default: Imagen },
      "next/navigation": { useRouter: () => ({ refresh: () => undefined }) },
      "@/lib/navigation/tarjeta-tocada": { fotoYaVista: (src: string) => (src === FOTO ? vista : null) },
    },
    aislarEntrada: { reales: ["@/lib/utils", "@/lib/video-thumbnail", "@/components/product/foto-publicacion", "./foto-ya-vista", "@/components/product/foto-ya-vista"] },
  });
  const Galeria = modulo[exporta];
  assert.ok(Galeria, `${archivo} ya no exporta ${exporta}`);
  return pintor.montar((p: object) => expandir(Galeria(p)), { images, title: "Pozol" });
}

const carrusel = (images: string[], vista?: string) => montar("components/product/product-gallery-carousel.tsx", "ProductGalleryCarousel", images, vista);
const galeria = (images: string[], vista?: string) => montar("components/product/product-gallery.tsx", "ProductGallery", images, vista);

/** El navegador avisa de que esa foto no cargo. */
function falla(nodo: unknown, src: string) {
  const foto = fotos(nodo).find(({ props }) => props.src === src);
  assert.ok(foto, `no se pinta ${src}`);
  assert.equal(typeof foto.props.onError, "function", "nadie se entera de que la foto fallo");
  (foto.props.onError as () => void)();
}

for (const [donde, abrir] of [["telefono", carrusel], ["computadora", galeria]] as const) {
  test(`${donde}: la foto sola que no carga dice que no esta disponible`, async () => {
    const pantalla = await abrir([FOTO]);
    assert.equal(huecos(pantalla.arbol()), 0, "con la foto bien no hay hueco");
    falla(pantalla.arbol(), FOTO);
    assert.deepEqual(direcciones(pantalla.arbol()), [], "sigue la foto rota");
    assert.equal(huecos(pantalla.arbol()), 1);
  });

  for (const [cuantas, images] of [["sola", [FOTO]], ["entre varias", [FOTO, OTRA]]] as const) {
    test(`${donde}: si la foto ${cuantas} no carga y la pequena de la tarjeta ya se veia, se queda la pequena`, async () => {
      const pantalla = await abrir([...images], PEQUENA);
      assert.deepEqual(direcciones(pantalla.arbol()), [PEQUENA, ...images]);
      falla(pantalla.arbol(), FOTO);
      assert.deepEqual(direcciones(pantalla.arbol()), [PEQUENA, ...images.slice(1)]);
      assert.equal(huecos(pantalla.arbol()), 0, "el hueco tapa una foto que si se ve");
    });
  }
}

test("carrusel: el lector de pantalla dice de que es la galeria, con su acento", async () => {
  const [galeriaDe] = elementos((await carrusel([FOTO, OTRA])).arbol()).filter(({ props }) => props["aria-roledescription"] === "carrusel");
  assert.equal(galeriaDe?.props["aria-label"], "Galería de Pozol");
});

test("carrusel: solo cambia la foto que no carga; las demas siguen, y se cuentan y se deslizan igual", async () => {
  const pantalla = await carrusel([FOTO, OTRA, VIDEO]);
  const diapositivas = () => elementos(pantalla.arbol()).filter(({ props }) => props["aria-roledescription"] === "diapositiva");
  const cajas = () => diapositivas().map(({ props }) => [props.className, props["aria-label"]]);
  const antes = { cajas: cajas(), puntos: pantalla.botones() };

  falla(pantalla.arbol(), OTRA);
  assert.deepEqual(diapositivas().map(huecos), [0, 1, 0]);
  assert.deepEqual(direcciones(pantalla.arbol()), [FOTO]);
  assert.deepEqual({ cajas: cajas(), puntos: pantalla.botones() }, antes);
  assert.match(textoDe(pantalla.arbol()), /1 \/ 3/);
});

const celdas = (pantalla: ComponentePintado) => elementos(pantalla.arbol()).filter((elemento) => clases(elemento).includes("cursor-pointer"));
const visor = (pantalla: ComponentePintado) => elementos(pantalla.arbol()).find(({ props }) => props.role === "dialog");
const tocar = (elemento: Elemento | undefined) => (elemento?.props.onClick as () => void)();

test("cuadricula: solo cambia la celda de la foto que no carga, y todas se siguen abriendo", async () => {
  const pantalla = await galeria([FOTO, OTRA, VIDEO]);
  falla(pantalla.arbol(), OTRA);
  assert.deepEqual(celdas(pantalla).map(huecos), [0, 1, 0]);
  assert.deepEqual(direcciones(celdas(pantalla)[0]), [FOTO]);
  assert.equal(direcciones(celdas(pantalla)[2]).length, 1, "la miniatura del video sigue");

  tocar(celdas(pantalla)[1]);
  assert.deepEqual(direcciones(visor(pantalla)), [OTRA], "ampliada se vuelve a intentar");
});

test("vista ampliada: la foto que no carga lo dice, y las otras se siguen viendo", async () => {
  const pantalla = await galeria([FOTO, OTRA]);
  tocar(celdas(pantalla)[0]);
  assert.equal(huecos(visor(pantalla)), 0);
  falla(visor(pantalla), FOTO);
  assert.deepEqual(direcciones(visor(pantalla)), [], "sigue la foto rota");
  assert.equal(huecos(visor(pantalla)), 1);
  assert.deepEqual(celdas(pantalla).map(huecos), [0, 0], "la cuadricula no cambia");

  tocar(visor(pantalla));
  assert.equal(visor(pantalla), undefined, "se cierra igual");
  tocar(celdas(pantalla)[1]);
  assert.deepEqual(direcciones(visor(pantalla)), [OTRA]);
  assert.equal(huecos(visor(pantalla)), 0);
});
