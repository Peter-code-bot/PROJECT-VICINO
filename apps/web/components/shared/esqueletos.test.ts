/**
 * Con «reducir movimiento» activado, ningún esqueleto de carga brilla. Antes solo
 * se apagaban los que van dentro de `.esqueleto-demorado`: el cuadro de video de la
 * ficha, las cargas de comunidades y la de rankings seguían moviéndose.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

/** Desde apps/web, como corre el paso de CI. Sin comentarios. */
const hoja = () => readFileSync(join(process.cwd(), "app/globals.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** Los bloques `@media (prefers-reduced-motion: reduce)`, con el sitio donde empieza cada uno. */
function conMenosMovimiento(css: string): Array<{ desde: number; cuerpo: string }> {
  return [...css.matchAll(/@media \(prefers-reduced-motion: reduce\) \{/g)].map(({ index, 0: abre }) => {
    const inicio = index + abre.length;
    let abiertas = 1;
    let fin = inicio;
    for (; abiertas > 0 && fin < css.length; fin++) abiertas += css[fin] === "{" ? 1 : css[fin] === "}" ? -1 : 0;
    return { desde: index, cuerpo: css.slice(inicio, fin - 1) };
  });
}

test("con «reducir movimiento» ningún esqueleto brilla ni se queda con la franja detenida", () => {
  const css = hoja();
  const brilla = css.search(/^\.skeleton \{[^}]*animation: shimmer/m);
  assert.ok(brilla >= 0, "cambió la regla que hace brillar los esqueletos");
  const reglas = conMenosMovimiento(css)
    // Con el mismo peso, gana la regla que va después.
    .filter(({ desde }) => desde > brilla)
    .flatMap(({ cuerpo }) => [...cuerpo.matchAll(/([^{}]+)\{([^{}]*)\}/g)])
    .filter(([, selectores = ""]) => selectores.split(",").some((selector) => selector.trim() === ".skeleton"))
    .map(([, , declaraciones = ""]) => declaraciones)
    .join(";");
  assert.match(reglas, /(^|[;\s])animation: none/, "los esqueletos siguen moviéndose");
  const fondo = /(?:^|[;\s])background: ([^;]+)/.exec(reglas)?.[1];
  assert.ok(fondo && !fondo.includes("gradient"), "la franja queda detenida, como una mancha");
});

/** Las variables de un tema. El oscuro solo cambia algunas: las demas son las del claro. */
function variables(css: string, tema: "claro" | "oscuro"): Map<string, string> {
  const bloques = [...css.matchAll(/^(:root|\.dark) \{([^}]*)\}/gm)].filter(([, selector]) => tema === "oscuro" || selector === ":root");
  return new Map(bloques.flatMap(([, , cuerpo = ""]) => [...cuerpo.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(([, nombre = "", valor = ""]): [string, string] => [nombre, valor.trim()])));
}

/** La luminancia de un color, siguiendo las variables que lo nombran. */
function luminancia(color: string, deTema: Map<string, string>): number {
  const variable = /^var\((--[\w-]+)\)$/.exec(color)?.[1];
  if (variable) return luminancia(deTema.get(variable) ?? "", deTema);
  const canales = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(color)?.slice(1).map((par) => Number.parseInt(par, 16) / 255);
  assert.ok(canales, `no es un color: ${color}`);
  const [rojo = 0, verde = 0, azul = 0] = canales.map((canal) => (canal <= 0.04045 ? canal / 12.92 : ((canal + 0.055) / 1.055) ** 2.4));
  return 0.2126 * rojo + 0.7152 * verde + 0.0722 * azul;
}

test("la franja se nota poco en los dos temas: ni casi negra en el claro ni casi blanca en el oscuro", () => {
  const css = hoja();
  const [orilla, franja] = /^\.skeleton \{[^}]*linear-gradient\(90deg, (var\(--[\w-]+\)) 25%, (var\(--[\w-]+\)) 50%/m.exec(css)?.slice(1) ?? [];
  assert.ok(orilla && franja, "cambió la regla de la franja");
  for (const tema of ["claro", "oscuro"] as const) {
    const deTema = variables(css, tema);
    const [menor = 0, mayor = 0] = [orilla, franja].map((color) => luminancia(color, deTema)).sort((a, b) => a - b);
    const contraste = (mayor + 0.05) / (menor + 0.05);
    assert.ok(contraste > 1.1 && contraste < 1.5, `${tema}: contraste de ${contraste.toFixed(2)} a 1`);
  }
});
