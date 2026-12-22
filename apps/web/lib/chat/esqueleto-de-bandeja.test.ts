/**
 * SkeletonLista sin su relleno propio: dentro de la bandeja, que ya trae px-4,
 * sus tarjetas quedaban 16 px mas adentro que las filas. La opcion es solo
 * para la bandeja; el valor por omision pinta lo de siempre (siete pantallas
 * mas lo usan).
 */
import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { SkeletonLista } from "@/components/shared/loading-skeletons";

/** Las clases del contenedor de las tarjetas: el primer div con space-y-3. */
function clasesDelContenedor(html: string): string[] {
  const coincidencia = /<div class="([^"]*space-y-3[^"]*)"/.exec(html);
  assert.ok(coincidencia, "no hay contenedor space-y-3");
  return coincidencia[1]!.split(/\s+/);
}

test("por omision SkeletonLista conserva su relleno px-4 pt-4", () => {
  const html = renderToStaticMarkup(createElement(SkeletonLista, { n: 2 }));
  assert.deepEqual(clasesDelContenedor(html), ["space-y-3", "px-4", "pt-4"]);
});

test("sinRelleno: false pinta exactamente lo mismo que por omision", () => {
  assert.equal(
    renderToStaticMarkup(createElement(SkeletonLista, { n: 3, sinRelleno: false })),
    renderToStaticMarkup(createElement(SkeletonLista, { n: 3 })),
  );
});

test("sinRelleno quita el relleno de fuera y deja igual lo de dentro", () => {
  const con = renderToStaticMarkup(createElement(SkeletonLista, { n: 2 }));
  const sin = renderToStaticMarkup(createElement(SkeletonLista, { n: 2, sinRelleno: true }));
  assert.deepEqual(clasesDelContenedor(sin), ["space-y-3"]);
  // Solo cambia ese atributo: las tarjetas (avatar de 48 px, alto de fila) siguen igual.
  assert.equal(sin, con.replace('class="space-y-3 px-4 pt-4"', 'class="space-y-3"'));
});
