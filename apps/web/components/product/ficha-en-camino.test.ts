/**
 * Al tocar una tarjeta, la ficha tarda en llegar del servidor. Mientras tanto se
 * veía un cuadro gris, aunque la foto, el título y el precio ya estaban en la
 * pantalla anterior. Aquí se pintan el loading.tsx real, las dos galerías reales
 * y la tarjeta real.
 */
import assert from "node:assert/strict";
import { before, test } from "node:test";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import CargandoFicha from "@/app/(marketplace)/[categoria]/[slug]/loading";
import { MuroSesionProvider } from "@/components/auth/muro-sesion";
import { ANCHO_FOTO_FICHA } from "@/components/product/foto-ya-vista";
import { ProductGalleryCarousel } from "@/components/product/product-gallery-carousel";
import { SkeletonFicha } from "@/components/shared/loading-skeletons";
import * as memoria from "@/lib/navigation/tarjeta-tocada";
import { buscarElementos, cargarReal } from "@/lib/pruebas/cargar-real";
import { pintorDeCliente } from "@/lib/pruebas/pintar-cliente";

const { recordarTarjetaTocada } = memoria;
type TarjetaTocada = memoria.TarjetaTocada;

const RUTA = "/deportes/bicicleta-de-montana";
const FOTO = "/fotos/bicicleta.jpg";
const VISTA = "https://vicino.test/_next/image?url=bicicleta&w=640&q=75";
const TARJETA: TarjetaTocada = {
  ruta: RUTA, titulo: "Bicicleta de montaña", precio: 1500, modoPrecio: "precio", unidadPrecio: "dia", imagen: FOTO, fotoVista: VISTA,
};
const OTRA = "/fotos/otra.jpg";
const OTRA_TARJETA: TarjetaTocada = { ...TARJETA, ruta: "/deportes/otra-bicicleta", titulo: "Otra bicicleta", imagen: OTRA };

const ROUTER: AppRouterInstance = {
  back() {}, forward() {}, refresh() {}, push() {}, replace() {}, prefetch() {}, bfcacheId: "prueba",
};

const pintar = (nodo: ReactNode, ruta = RUTA): string =>
  renderToStaticMarkup(
    createElement(AppRouterContext.Provider, { value: ROUTER }, createElement(PathnameContext.Provider, { value: ruta }, nodo)),
  );

const imagenes = (html: string): string[] => html.match(/<img\b[^>]*>/g) ?? [];
const atributo = (etiqueta: string | undefined, nombre: string): string | undefined =>
  etiqueta?.match(new RegExp(`\\s${nombre}="([^"]*)"`, "i"))?.[1]?.replaceAll("&amp;", "&");
const conLaVista = (html: string): string[] => imagenes(html).filter((img) => atributo(img, "src") === VISTA);
const grande = (html: string): string | undefined => imagenes(html).find((img) => atributo(img, "srcset"));

// La de computadora guarda por el servidor, que aquí no se puede cargar.
let ProductGallery: (props: { images: string[]; title: string }) => ReactNode;
before(async () => {
  ({ ProductGallery } = await cargarReal<{ ProductGallery: typeof ProductGallery }>("components/product/product-gallery.tsx", {
    stubs: { "@/app/(marketplace)/vender/guardar-galeria": {}, "@/lib/navigation/tarjeta-tocada": memoria },
  }));
});

const GALERIAS: Array<[string, (images: string[]) => ReactNode]> = [
  ["teléfono", (images) => createElement(ProductGalleryCarousel, { images, title: "Bicicleta" })],
  ["computadora", (images) => createElement(ProductGallery, { images, title: "Bicicleta" })],
];

// Antes de tocar nada: quien llega por un enlace directo o recarga.
const SIN_TOCAR = pintar(createElement(CargandoFicha));

test("al tocar una tarjeta se ven su foto, su título y su precio mientras llega la ficha", () => {
  recordarTarjetaTocada(TARJETA);
  const html = pintar(createElement(CargandoFicha));
  assert.match(html, />Bicicleta de montaña</);
  assert.match(html, />\$1,500<span[^>]*> por día</);
  assert.equal(conLaVista(html).length, 1, "la foto que la tarjeta ya tenía");
});

test("la foto grande se pide desde el toque, con la misma dirección que usa la ficha", () => {
  recordarTarjetaTocada(TARJETA);
  const alTocar = grande(pintar(createElement(CargandoFicha)));
  assert.ok(alTocar, "no se pide al tocar");
  // Las dos galerías están en la página a la vez: una dirección distinta sería una descarga más.
  for (const [donde, galeria] of GALERIAS) for (const images of [[FOTO], [FOTO, OTRA]]) {
    const enLaFicha = grande(pintar(galeria(images)));
    for (const dato of ["srcset", "sizes"]) assert.equal(atributo(enLaFicha, dato), atributo(alTocar, dato), `${donde}, ${images.length}: ${dato}`);
  }
});

test("el título adelantado parte las líneas donde las partirá el de la ficha", () => {
  recordarTarjetaTocada(TARJETA);
  const Sesion = MuroSesionProvider as (props: { haySesion: boolean; children?: ReactNode }) => ReactNode;
  const conSesion = (haySesion: boolean) => pintar(createElement(Sesion, { haySesion }, createElement(CargandoFicha)));
  // El h1 de la ficha toma de la regla global su interlineado y su espacio entre letras.
  const titulo = (html: string) => html.match(/<h1\b[^>]*>Bicicleta de montaña<\/h1>/)?.[0];
  assert.ok(titulo(conSesion(false)), "no es un h1");
  // En computadora, el botón de compartir le quita ancho al título; con sesión, también el de reportar.
  assert.match(titulo(conSesion(true)) ?? "", /\bmd:mr-\[82px\]/);
  assert.match(titulo(conSesion(false)) ?? "", /\bmd:mr-\[52px\]/);
});

test("en computadora, el pie de la página no sube a media pantalla mientras llega la ficha", () => {
  recordarTarjetaTocada(TARJETA);
  // Lo adelantado es más corto que la ficha; el pie va justo debajo de este contenedor.
  const contenedor = pintar(createElement(CargandoFicha)).match(/<div class="([^"]*)"/)?.[1];
  assert.match(contenedor ?? "", /\bmd:min-h-dvh\b/);
});

test("en computadora, las miniaturas de la galería no piden la foto al ancho de la principal", () => {
  const html = pintar(createElement(ProductGallery, { images: [FOTO, OTRA], title: "Bicicleta" }));
  const [principal, miniatura] = imagenes(html).filter((img) => atributo(img, "srcset")).map((img) => atributo(img, "sizes"));
  assert.equal(principal, ANCHO_FOTO_FICHA);
  assert.notEqual(miniatura, ANCHO_FOTO_FICHA);
});

/** El marco real que envuelve todas las pantallas, con sus efectos en marcha. */
async function marcoDeLaApp(): Promise<{ ir: (ruta: string) => void; salir: () => void }> {
  let efectos: Array<{ deps?: readonly unknown[]; limpiar?: (() => void) | void }> = [];
  let ruta = "/";
  let turno = 0;
  const useEffect = (efecto: () => (() => void) | void, deps?: readonly unknown[]) => {
    const previo = efectos[turno];
    const numero = turno;
    turno += 1;
    if (previo && deps && deps.every((dep, i) => Object.is(dep, previo.deps?.[i]))) return;
    previo?.limpiar?.();
    const nuevo = { deps, limpiar: efecto() };
    efectos = [...efectos.slice(0, numero), nuevo, ...efectos.slice(numero + 1)];
  };
  const { MainWrapper } = await cargarReal<{ MainWrapper: (props: { children: ReactNode }) => ReactNode }>(
    "components/layout/main-wrapper.tsx",
    { stubs: { react: { useEffect }, "next/navigation": { usePathname: () => ruta }, "@/lib/navigation/tarjeta-tocada": memoria } },
  );
  return {
    ir: (nueva) => {
      ruta = nueva;
      turno = 0;
      MainWrapper({ children: null });
    },
    salir: () => {
      for (const { limpiar } of efectos) limpiar?.();
      efectos = [];
    },
  };
}

test("al salir de la ficha la tarjeta se olvida: quien vuelve por otro lado no ve datos viejos", async () => {
  const deSiempre = pintar(createElement(SkeletonFicha));
  const app = await marcoDeLaApp();
  const abrir = () => {
    app.ir("/");
    recordarTarjetaTocada(TARJETA);
    app.ir(RUTA);
    assert.notEqual(pintar(createElement(CargandoFicha)), deSiempre, "en su ficha se adelanta");
  };

  abrir();
  app.ir("/perfil");
  assert.equal(pintar(createElement(CargandoFicha)), deSiempre, "volvió desde el perfil");
  for (const [donde, galeria] of GALERIAS) assert.equal(conLaVista(pintar(galeria([FOTO]))).length, 0, `${donde}: la foto vieja`);

  abrir();
  app.salir();
  assert.equal(pintar(createElement(CargandoFicha)), deSiempre, "volvió de iniciar sesión, que vive fuera de este marco");

  app.ir("/");
  recordarTarjetaTocada(TARJETA);
  app.ir("/chat");
  assert.equal(pintar(createElement(CargandoFicha)), deSiempre, "tocó la tarjeta y se fue antes de que abriera");
});

test("sin tarjeta tocada, o si es la de otra publicación, sale el esqueleto de siempre", () => {
  const deSiempre = pintar(createElement(SkeletonFicha));
  assert.equal(SIN_TOCAR, deSiempre, "enlace directo");
  recordarTarjetaTocada(OTRA_TARJETA);
  assert.equal(pintar(createElement(CargandoFicha)), deSiempre, "otra publicación");
  recordarTarjetaTocada({ ...TARJETA, imagen: null, fotoVista: null });
  assert.equal(pintar(createElement(CargandoFicha)), deSiempre, "sin foto");
});

test("de un video se adelantan el título y el precio, no una foto", () => {
  recordarTarjetaTocada({ ...TARJETA, imagen: "/fotos/bicicleta.mp4" });
  const html = pintar(createElement(CargandoFicha));
  assert.match(html, />Bicicleta de montaña</);
  assert.deepEqual(imagenes(html), []);
});

test("la ficha deja la foto de la tarjeta debajo mientras baja la grande", () => {
  for (const [donde, galeria] of GALERIAS) {
    recordarTarjetaTocada(TARJETA);
    assert.equal(conLaVista(pintar(galeria([FOTO]))).length, 1, `${donde}: una foto`);
    assert.equal(conLaVista(pintar(galeria([FOTO, OTRA]))).length, 1, `${donde}: varias fotos`);
    recordarTarjetaTocada(OTRA_TARJETA);
    assert.equal(conLaVista(pintar(galeria([FOTO]))).length, 0, `${donde}: la tarjeta era de otra publicación`);
  }
});

test("la tarjeta recuerda lo que enseña al abrir su ficha", async () => {
  const recordadas: TarjetaTocada[] = [];
  const pintor = pintorDeCliente();
  const { ProductCard } = await cargarReal<{ ProductCard: (props: unknown) => unknown }>("components/product/product-card.tsx", {
    stubs: {
      react: pintor.react,
      "@/lib/navigation/tarjeta-tocada": { recordarTarjetaTocada: (tarjeta: TarjetaTocada) => recordadas.push(tarjeta) },
      "@/hooks/use-favorite": { useFavorite: () => ({ isFavorite: false, isPending: false, toggle: () => undefined }) },
      "@/hooks/use-visible-impression": { useVisibleImpression: () => undefined },
    },
    aislarEntrada: { reales: ["@/lib/utils", "@/lib/video-thumbnail"] },
  });
  const pantalla = pintor.montar(ProductCard, {
    id: "p1", titulo: TARJETA.titulo, precio: 1500, modoPrecio: "precio", unidadPrecio: "dia", imagen: FOTO, categoria: "otra", slug: "bicicleta-de-montana",
    vendedor: { nombre: "Ana", trust_level: "nuevo" }, rating: 0, reviewsCount: 0,
    categories: [{ slug: "deportes", nombre: "Deportes", is_primary: true }],
  });
  const abrir = (img: { complete: boolean; naturalWidth: number; currentSrc: string } | null) => {
    const marco = buscarElementos(pantalla.arbol(), "div").find((div) => div.props?.ref);
    assert.ok(marco, "la tarjeta ya no tiene el marco de la foto");
    (marco.props?.ref as { current: unknown }).current = { style: {}, querySelector: () => img };
    const enlace = (pantalla.arbol() as { props: { onNavigate: () => void } }).props;
    enlace.onNavigate();
    return recordadas.at(-1);
  };

  assert.deepEqual(abrir({ complete: true, naturalWidth: 640, currentSrc: VISTA }), TARJETA);
  assert.equal(abrir({ complete: false, naturalWidth: 0, currentSrc: VISTA })?.fotoVista, null, "la foto aún no bajaba");
  assert.equal(abrir(null)?.fotoVista, null, "la foto ya no existe");
});
