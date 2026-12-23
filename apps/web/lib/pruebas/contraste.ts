/** Cuentas de contraste (WCAG) sobre los colores de app/globals.css, para las pruebas que miden si algo se lee. */
import { readFileSync } from "node:fs";

const css = readFileSync("app/globals.css", "utf8");

export type Color = [number, number, number];
const deHex = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Color;
export const mezclar = (encima: Color, debajo: Color, alfa: number) => encima.map((c, i) => c * alfa + debajo[i]! * (1 - alfa)) as Color;
const luz = (color: Color) => {
  const [r, g, b] = color.map((c) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4)) as Color;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contraste = (a: Color, b: Color) => (Math.max(luz(a), luz(b)) + 0.05) / (Math.min(luz(a), luz(b)) + 0.05);

/** Lo que vale una variable en claro (la primera vez que aparece) o en oscuro (la segunda, si la hay). */
function valor(nombre: string, oscuro: boolean): string {
  const valores = [...css.matchAll(new RegExp(`--${nombre}:\\s*([^;]+);`, "g"))].map((hallado) => hallado[1]!.trim());
  const hallado = (oscuro && valores[1]) || valores[0];
  if (!hallado) throw new Error(`Falta --${nombre} en globals.css`);
  return hallado;
}

export function color(nombre: string, oscuro: boolean): Color {
  const suyo = valor(nombre, oscuro);
  const otro = suyo.match(/^var\(--([\w-]+)\)$/);
  return otro ? color(otro[1]!, oscuro) : deHex(suyo);
}

/** Un fondo con un tinte rgba() encima, como --brand-tint. */
export function conTinte(tinte: string, fondo: Color, oscuro: boolean): Color {
  const [r, g, b, alfa] = valor(tinte, oscuro).match(/[\d.]+/g)!.map(Number) as [number, number, number, number];
  return mezclar([r, g, b], fondo, alfa);
}
