/**
 * Las filas de categoría del inicio no se dibujan hasta que se acercan: el navegador les guarda su sitio
 * con el alto que tienen (330 px; 362 con la tarjeta ancha). Va en el contenedor de la fila y no en la
 * <section> de adentro, que el carrusel desborda; «Recientes» y lo demás quedan como siempre.
 *
 * Solo pasa con las que venían en la página. Al regresar de una publicación el inicio se vuelve a armar y se
 * baja en el acto al punto donde estaba: ahí los altos tienen que ser los de verdad, no los guardados.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buscarElementos, cargarReal } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente } from "../../lib/pruebas/pintar-cliente";

type Fila = { slug: string; name: string; content: ReactNode };
type Props = { rows: Fila[]; intro: ReactNode; recent: ReactNode; tail: ReactNode; empty: ReactNode; viewerUniversity?: string; universityRows?: Omit<Fila, "name">[] };

const pieza = (nombre: string) => createElement("section", { id: nombre });
const PROPS: Props = {
  rows: ["comida", "hogar", "ropa"].map((slug) => ({ slug, name: slug, content: pieza(slug) })),
  intro: pieza("ranking"), recent: pieza("recientes"), tail: pieza("mas"), empty: pieza("vacio"),
};
const DIFERIDA = "[content-visibility:auto] [contain-intrinsic-size:auto_330px] sm:[contain-intrinsic-size:auto_362px]";

const stubs = (cats = "") => ({
  "next/navigation": { useSearchParams: () => new URLSearchParams({ cats }) },
  "@/components/auth/auth-link": { default: (props: object) => createElement("a", props) },
  "@/components/auth/muro-sesion": { useMuroSesion: () => ({ pedirSesion: () => true }) },
  "@/lib/haptics": { hapticSelection: async () => {} },
});

/** Cada contenedor con lo que lleva adentro, en orden: «+comida» si espera a acercarse. */
const orden = (html: string) => [...html.matchAll(/(?:<div class="([^"]*)">)?<section id="(\w+)"><\/section>/g)]
  .map(([, clases = "", nombre]) => `${clases.includes("content-visibility") ? "+" : ""}${nombre}`).join(" ");

test("en la página que manda el servidor esperan las filas de categoría, y nada más", async () => {
  const { HomeCategoryOrder } = await cargarReal<{ HomeCategoryOrder: ComponentType<Props> }>("components/home/home-category-order.tsx", { stubs: stubs() });
  const html = renderToStaticMarkup(createElement(HomeCategoryOrder, PROPS));
  assert.equal(orden(html), "ranking recientes +comida +hogar +ropa mas");
  assert.ok(html.includes(`<div class="px-4 pb-8 ${DIFERIDA}"><section id="comida">`));
});

test("la fila elegida sube al principio y las demás conservan su orden; el campus no espera", async () => {
  const pintar = async (cats: string, props = PROPS) => {
    const { HomeCategoryOrder } = await cargarReal<{ HomeCategoryOrder: ComponentType<Props> }>("components/home/home-category-order.tsx", { stubs: stubs(cats) });
    return orden(renderToStaticMarkup(createElement(HomeCategoryOrder, props)));
  };
  assert.equal(await pintar("ropa"), "+ropa ranking recientes +comida +hogar mas");
  assert.equal(await pintar("universidad,hogar", { ...PROPS, viewerUniversity: "BUAP", universityRows: [{ slug: "hogar", content: pieza("campus") }] }), "campus");
});

/** Como lo llama React en el navegador: `conLaPagina` es la primera pintada, sobre el HTML del servidor. */
async function enElNavegador(conLaPagina: boolean) {
  const pintor = pintorDeCliente();
  let primera = conLaPagina;
  const alInicio: unknown[] = [];
  const { HomeCategoryOrder } = await cargarReal<{ HomeCategoryOrder: (props: Props) => unknown }>("components/home/home-category-order.tsx", {
    stubs: {
      ...stubs(),
      react: {
        ...pintor.react,
        useMemo: (crear: () => unknown) => crear(),
        useCallback: (funcion: unknown) => funcion,
        useSyncExternalStore: (_oir: unknown, ahora: () => unknown, delServidor: () => unknown) => (primera ? delServidor() : ahora()),
      },
    },
    globales: { window: { location: { href: "https://vicino.invalid/" }, history: { replaceState: () => {} }, scrollTo: (donde: unknown) => { alInicio.push(donde); } } },
  });
  const pintada = pintor.montar(HomeCategoryOrder, PROPS);
  const ver = () => {
    const contenedores = buscarElementos(pintada.arbol(), "div").filter(({ props }) => String(props?.className).startsWith("px-4 pb-8"));
    primera = false;
    return contenedores.map(({ props }) => {
      const { id } = (props?.children as { props: { id: string } }).props;
      return `${String(props?.className).includes("content-visibility") ? "+" : ""}${id}`;
    }).join(" ");
  };
  return { ver, alInicio, tocar: pintada.tocar };
}

test("al regresar de una publicación las filas tienen su alto de verdad desde el principio", async () => {
  const { ver } = await enElNavegador(false);
  assert.equal(ver(), "recientes comida hogar ropa mas");
  assert.equal(ver(), "recientes comida hogar ropa mas");
});

test("en la página abierta siguen esperando al pintarse otra vez, y elegir una categoría la sube y va arriba", async () => {
  const { ver, tocar, alInicio } = await enElNavegador(true);
  assert.equal(ver(), "recientes +comida +hogar +ropa mas");
  assert.equal(ver(), "recientes +comida +hogar +ropa mas");
  await tocar("hogar");
  assert.equal(ver(), "+hogar recientes +comida +ropa mas");
  assert.deepEqual(alInicio, [{ top: 0, behavior: "instant" }]);
});
