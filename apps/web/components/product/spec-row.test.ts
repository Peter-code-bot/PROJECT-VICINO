/**
 * La fila de datos de la ficha en los teléfonos más comunes.
 *
 * Con cuatro datos, a 375 px «paquetería» cabía por menos de un píxel: con la letra un
 * poco más grande se partía en dos renglones. La fila ya se apretaba en teléfonos
 * chicos, pero `max-[375px]` significa «menos de 375» y dejaba fuera a los de 375.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { compile } from "tailwindcss";
import { cargarReal } from "../../lib/pruebas/cargar-real";

/** Las propiedades de CSS que las clases `max-[…]` de la fila cambian en ese ancho. */
async function seAprietaA(ancho: number, publicacion: object = {}): Promise<string[]> {
  const { SpecRow } = await cargarReal<{ SpecRow: ComponentType<Record<string, unknown>> }>("components/product/spec-row.tsx");
  const html = renderToStaticMarkup(createElement(SpecRow, {
    estado: "como_nuevo", color: "Blanco", deliveryLabel: "Envío por paquetería", createdAt: new Date().toISOString(), tipo: "producto", ...publicacion,
  }));
  const clases = [...html.matchAll(/class="([^"]*)"/g)].flatMap(([, lista = ""]) => lista.split(" ")).filter((clase) => clase.startsWith("max-["));
  const css = (await compile("@theme { --text-xs: .75rem; --spacing: .25rem; } @tailwind utilities;")).build(clases);
  return propiedadesPorLimite(css).filter(({ limite }) => ancho < limite).map(({ propiedad }) => propiedad).sort();
}

/**
 * Las propiedades que el CSS cambia bajo cada `@media (width < N px)`. Tailwind
 * escribe lo mismo de dos formas segun la version: hasta la 4.2, el @media
 * dentro de la regla (`.clase { @media (…) { propiedad } }`); desde la 4.3, la
 * regla dentro del @media (`@media (…) { .clase { propiedad } }`). Se leen las dos.
 */
function propiedadesPorLimite(css: string): Array<{ limite: number; propiedad: string }> {
  const salida: Array<{ limite: number; propiedad: string }> = [];
  for (const [, limite = "", cuerpo = ""] of css.matchAll(/@media \(width < (\d+)px\) \{((?:[^{}]|\{[^{}]*\})*)\}/g)) {
    for (const [, propiedad = ""] of cuerpo.matchAll(/(?:^|[{;])\s*([a-z-]+):/g)) salida.push({ limite: Number(limite), propiedad });
  }
  return salida;
}

test("a 360 y a 375 px se aprietan la separación y el margen, y la letra se queda igual", async () => {
  assert.deepEqual(await seAprietaA(360), ["column-gap", "padding-inline"]);
  assert.deepEqual(await seAprietaA(375), ["column-gap", "padding-inline"]);
});

test("con cuatro datos y una palabra larga de color, en un teléfono van de dos en dos y no se parte", async () => {
  for (const color of ["Anaranjado", "Verde transparente", " Multicolor "]) {
    for (const ancho of [320, 360, 390, 430]) assert.ok((await seAprietaA(ancho, { color })).includes("grid-template-columns"), `${color} a ${ancho}`);
    assert.deepEqual(await seAprietaA(768, { color }), [], color);
  }
  // Los colores cortos caben en cuatro, y con tres datos hay lugar de sobra.
  for (const publicacion of [{ color: "Azul turquesa" }, { color: "Anaranjado", estado: null }, { color: "Anaranjado", deliveryLabel: "" }]) {
    assert.deepEqual(await seAprietaA(360, publicacion), ["column-gap", "padding-inline"], JSON.stringify(publicacion));
  }
});

test("a 390 px la fila va como siempre", async () => {
  assert.deepEqual(await seAprietaA(390), []);
});
