/**
 * La fila de datos de la ficha en los teléfonos más comunes.
 *
 * Con cuatro datos, «paquetería» se partía en dos renglones a 360 y 375 px. La fila ya
 * se apretaba en teléfonos chicos, pero `max-[360px]` significa «menos de 360»: se
 * quedaban fuera justo los de 360 y 375.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { compile } from "tailwindcss";
import { cargarReal } from "../../lib/pruebas/cargar-real";

/** Las propiedades de CSS que las clases `max-[…]` de la fila cambian en ese ancho. */
async function seAprietaA(ancho: number): Promise<string[]> {
  const { SpecRow } = await cargarReal<{ SpecRow: ComponentType<Record<string, unknown>> }>("components/product/spec-row.tsx");
  const html = renderToStaticMarkup(createElement(SpecRow, {
    estado: "como_nuevo", color: "Blanco", deliveryLabel: "Envío por paquetería", createdAt: new Date().toISOString(), tipo: "producto",
  }));
  const clases = [...html.matchAll(/class="([^"]*)"/g)].flatMap(([, lista = ""]) => lista.split(" ")).filter((clase) => clase.startsWith("max-["));
  const css = (await compile("@theme { --text-xs: .75rem; --spacing: .25rem; } @tailwind utilities;")).build(clases);
  return [...css.matchAll(/@media \(width < (\d+)px\) \{\s*([a-z-]+):/g)]
    .filter(([, limite]) => ancho < Number(limite)).map(([, , propiedad = ""]) => propiedad).sort();
}

test("a 360 px se aprietan la letra, la separación y el margen", async () => {
  assert.deepEqual(await seAprietaA(360), ["column-gap", "font-size", "padding-inline"]);
});

test("a 375 px se aprietan la separación y el margen, y la letra se queda igual", async () => {
  assert.deepEqual(await seAprietaA(375), ["column-gap", "padding-inline"]);
});

test("a 390 px la fila va como siempre", async () => {
  assert.deepEqual(await seAprietaA(390), []);
});
