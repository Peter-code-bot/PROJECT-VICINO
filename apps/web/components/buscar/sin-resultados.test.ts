/** Una búsqueda sin resultados no termina ahí: se puede pedir, quitar los filtros, ampliar la zona o ver algo parecido. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal } from "../../lib/pruebas/cargar-real";
import type { SinResultadosProps } from "./sin-resultados";

const Enlace = ({ href, children }: { href: string; children?: unknown }) => createElement("a", { href }, children as string);

async function pintar(cambios: Partial<SinResultadosProps> = {}) {
  const { SinResultados } = await cargarReal<typeof import("./sin-resultados")>("components/buscar/sin-resultados.tsx", {
    stubs: {
      "next/link": { default: Enlace },
      "@/components/auth/auth-link": { default: Enlace },
      "@/components/home/hoja-de-zona": { ElegirZona: ({ children }: { children?: unknown }) => createElement("button", null, children as string) },
    },
  });
  const html = renderToStaticMarkup(createElement(SinResultados, {
    texto: "plomero", radio: null, sinFiltros: null, primeraPagina: null, sePuedePedir: true, categorias: [], ...cambios,
  }));
  return {
    html,
    enlaces: [...html.matchAll(/<a href="([^"]*)"[^>]*>(.*?)<\/a>/g)].map(([, href = "", texto = ""]) => [texto, href.replaceAll("&amp;", "&")]),
    botones: [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map(([, texto]) => texto),
  };
}

test("lo que no se encontró se puede pedir, con lo escrito ya puesto", async () => {
  const { html, enlaces } = await pintar();
  assert.match(html, /No encontramos publicaciones de «plomero»/);
  assert.deepEqual(enlaces, [["Pedirlo", "/?feed=solicitudes&pedir=plomero"]]);
});

test("lo escrito viaja entero en la dirección aunque lleve signos, y no pasa del largo del título", async () => {
  const { enlaces } = await pintar({ texto: "taxi & mudanza #1 «ya»" });
  assert.equal(new URL(enlaces[0]?.[1] ?? "", "https://x.invalid").searchParams.get("pedir"), "taxi & mudanza #1 «ya»");
  const largo = await pintar({ texto: "á".repeat(140) });
  assert.equal(new URL(largo.enlaces[0]?.[1] ?? "", "https://x.invalid").searchParams.get("pedir"), "á".repeat(100));
  const dibujos = await pintar({ texto: "😀".repeat(80) });
  assert.equal(new URL(dibujos.enlaces[0]?.[1] ?? "", "https://x.invalid").searchParams.get("pedir"), "😀".repeat(50), "el título se mide como lo mide la base");
});

test("con zona dice hasta dónde se buscó y deja cambiarla; con filtros, quitarlos", async () => {
  const { html, enlaces, botones } = await pintar({ radio: 10_000, sinFiltros: "/buscar?q=plomero" });
  assert.match(html, /a menos de 10 km de tu zona/);
  assert.deepEqual(botones, ["Cambiar zona o distancia"]);
  assert.deepEqual(enlaces.at(-1), ["Quitar filtros", "/buscar?q=plomero"]);
  assert.doesNotMatch((await pintar()).html, /km de tu zona/);
});

test("sin zona no ofrece cambiarla: se buscó en todos lados", async () => {
  assert.deepEqual((await pintar({ sinFiltros: "/buscar?q=plomero" })).botones, []);
});

test("enseña las categorías donde suele estar", async () => {
  const { html, enlaces } = await pintar({ categorias: [{ slug: "servicios-hogar", nombre: "Servicios del Hogar" }] });
  assert.match(html, /También puedes ver/);
  assert.deepEqual(enlaces.at(-1), ["Servicios del Hogar", "/buscar?category=servicios-hogar"]);
});

test("si no se puede pedir (es el nombre de alguien, o muy corto), no se ofrece", async () => {
  assert.deepEqual((await pintar({ sePuedePedir: false })).enlaces, []);
});

test("sin nada escrito habla de los filtros, no de una búsqueda vacía", async () => {
  const { html, enlaces } = await pintar({ texto: "", sePuedePedir: false, sinFiltros: "/buscar" });
  assert.match(html, /No hay publicaciones con estos filtros/);
  assert.doesNotMatch(html, /«»/);
  assert.deepEqual(enlaces, [["Quitar filtros", "/buscar"]]);
});

test("una página que ya no existe lo dice y regresa al principio, sin negar que hay publicaciones", async () => {
  const { html, enlaces } = await pintar({ primeraPagina: "/buscar?q=pan", sinFiltros: "/buscar", radio: 5000 });
  assert.match(html, /Ya no hay más resultados/);
  assert.doesNotMatch(html, /No encontramos/);
  assert.deepEqual(enlaces, [["Volver al principio", "/buscar?q=pan"]]);
});
