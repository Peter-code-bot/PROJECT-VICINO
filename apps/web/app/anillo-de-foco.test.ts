/**
 * El anillo que marca donde va el teclado se distingue del fondo en los dos temas.
 *
 * En oscuro usaba el verde de marca, que sobre el fondo de las tarjetas da 2.3 de
 * contraste. Lo que marca un control pide 3 (WCAG 1.4.11).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const css = readFileSync(new URL("./globals.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** Las variables que declaran los bloques de ese selector; la ultima gana. */
function variables(selector: string): Map<string, string> {
  const bloques = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, quien = ""]) => (quien.split(";").at(-1) ?? "").trim() === selector);
  return new Map(bloques.flatMap(([, , cuerpo = ""]) => [...cuerpo.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map(([, nombre = "", valor = ""]): [string, string] => [nombre, valor.trim()])));
}

const claro = variables(":root");
const temas = { claro, oscuro: new Map([...claro, ...variables(".dark")]) };

function color(tema: Map<string, string>, valor: string): number[] {
  const variable = valor.match(/^var\((--[\w-]+)\)$/)?.[1];
  if (variable) return color(tema, tema.get(variable) ?? assert.fail(`Falta ${variable}`));
  const hex = valor.match(/^#([0-9a-f]{6})$/i)?.[1] ?? assert.fail(`No es un color solido: ${valor}`);
  return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
}

const luz = (rgb: number[]) => rgb.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  .reduce((suma, v, i) => suma + v * [0.2126, 0.7152, 0.0722][i]!, 0);
const contraste = (a: number[], b: number[]) => { const [x, y] = [luz(a), luz(b)]; return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

const anillo = css.match(/^:focus-visible\s*\{[^}]*outline:\s*2px solid ([^;]+);/m)?.[1] ?? assert.fail("Falta el anillo general");

for (const [nombre, tema] of Object.entries(temas)) {
  for (const fondo of ["--bg", "--sidebar-bg", "--card"]) {
    test(`tema ${nombre}: el anillo se distingue sobre ${fondo}`, () => {
      const medida = contraste(color(tema, anillo), color(tema, `var(${fondo})`));
      assert.ok(medida >= 3, `${medida.toFixed(2)} de contraste`);
    });
  }
}
