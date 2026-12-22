/**
 * Al tocar una tarjeta, la ficha tarda en llegar del servidor. Mientras tanto se
 * veía un cuadro gris, aunque la foto, el título y el precio ya estaban en la
 * pantalla anterior. Aquí se pintan el loading.tsx real, las dos galerías reales
 * y la tarjeta real.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import CargandoFicha from "@/app/(marketplace)/[categoria]/[slug]/loading";
import { ProductGallery } from "@/components/product/product-gallery";
import { ProductGalleryCarousel } from "@/components/product/product-gallery-carousel";
import { SkeletonFicha } from "@/components/shared/loading-skeletons";
import { recordarTarjetaTocada, type TarjetaTocada } from "@/lib/navigation/tarjeta-tocada";
import { buscarElementos, cargarReal } from "@/lib/pruebas/cargar-real";
import { pintorDeCliente } from "@/lib/pruebas/pintar-cliente";

const RUTA = "/deportes/bicicleta-de-montana";
const FOTO = "/fotos/bicicleta.jpg";
const VISTA = "https://vicino.test/_next/image?url=bicicleta&w=640&q=75";
const TARJETA: TarjetaTocada = {
  ruta: RUTA, titulo: "Bicicleta de montaña", precio: 1500, modoPrecio: "precio", imagen: FOTO, fotoVista: VISTA,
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
  assert.match(html, />\$1,500</);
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
    id: "p1", titulo: TARJETA.titulo, precio: 1500, modoPrecio: "precio", imagen: FOTO, categoria: "otra", slug: "bicicleta-de-montana",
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
