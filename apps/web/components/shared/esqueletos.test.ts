/**
 * Con «reducir movimiento» activado, ningún esqueleto de carga brilla. Antes solo
 * se apagaban los que van dentro de `.esqueleto-demorado`: el cuadro de video de la
 * ficha, las cargas de comunidades y la de rankings seguían moviéndose.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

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

test("con «reducir movimiento» ningún esqueleto brilla", () => {
  // Desde apps/web, como corre el paso de CI.
  const css = readFileSync(join(process.cwd(), "app/globals.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const brilla = css.search(/^\.skeleton \{[^}]*animation: shimmer/m);
  assert.ok(brilla >= 0, "cambió la regla que hace brillar los esqueletos");
  const apagados = conMenosMovimiento(css)
    // Con el mismo peso, gana la regla que va después.
    .filter(({ desde }) => desde > brilla)
    .flatMap(({ cuerpo }) => [...cuerpo.matchAll(/([^{}]+)\{\s*animation: none;?\s*\}/g)])
    .flatMap(([, selectores = ""]) => selectores.split(",").map((selector) => selector.trim()));
  assert.ok(apagados.includes(".skeleton"), `solo se apagan: ${apagados.join(" · ")}`);
});
