/** Las pestañas del inicio que no están abiertas se leen: con menos contraste parecían apagadas. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const css = readFileSync("app/globals.css", "utf8");
const pestanas = readFileSync("components/home/home-tabs.tsx", "utf8");

type Color = [number, number, number];
const deHex = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Color;
const mezclar = (encima: Color, debajo: Color, alfa: number) => encima.map((c, i) => c * alfa + debajo[i]! * (1 - alfa)) as Color;
const luz = (color: Color) => {
  const [r, g, b] = color.map((c) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4)) as Color;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contraste = (a: Color, b: Color) => (Math.max(luz(a), luz(b)) + 0.05) / (Math.min(luz(a), luz(b)) + 0.05);

/** El valor de un color en claro (la primera vez que aparece) o en oscuro (la segunda, si la hay). */
function color(nombre: string, oscuro: boolean): Color {
  const valores = [...css.matchAll(new RegExp(`--${nombre}:\\s*([^;]+);`, "g"))].map((hallado) => hallado[1]!.trim());
  const valor = (oscuro && valores[1]) || valores[0]!;
  const otro = valor.match(/^var\(--([\w-]+)\)$/);
  return otro ? color(otro[1]!, oscuro) : deHex(valor);
}

for (const oscuro of [false, true]) {
  test(`una pestaña sin abrir tiene contraste de 3 o más (${oscuro ? "oscuro" : "claro"})`, () => {
    const cerradas = [...pestanas.matchAll(/"text-\[color:var\(--(fg|brand)\)\]\/(\d+) [^"]*"/g)];
    assert.equal(cerradas.length, 2);
    for (const cerrada of cerradas) {
      const [, nombre, alfa] = (oscuro && cerrada[0].match(/ dark:text-([\w-]+)\/(\d+)/)) || cerrada;
      const fondo = color("bg", oscuro);
      const valor = contraste(mezclar(color(nombre!, oscuro), fondo, Number(alfa) / 100), fondo);
      assert.ok(valor >= 3, `--${nombre} al ${alfa} %: ${valor.toFixed(2)}`);
    }
  });
}
