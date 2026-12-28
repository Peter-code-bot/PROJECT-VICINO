// globals.css escribe backdrop-filter dos veces, sin prefijo y con -webkit-,
// y aun asi el CSS de produccion traia SOLO -webkit-backdrop-filter, que
// Chromium ignora: en Android, la app de Android y Chrome el vidrio salia sin
// desenfoque y el contenido se leia a traves de el. El fuente estaba
// bien; lo rompia el build. Por eso esta prueba no lee el fuente: repite las
// dos etapas que lo transforman en `next build --webpack` y mira lo que sale.
//
//   1. @tailwindcss/postcss, en produccion, pasa todo por Lightning CSS
//      (optimize de @tailwindcss/node, que ya hace por dentro sus dos pasadas
//      y fija los navegadores objetivo). Ahi se perdia: Lightning CSS junta las
//      dos versiones en una sola declaracion y, si la -webkit- va DESPUES de la
//      que no lleva prefijo, la toma como la que manda y descarta la otra.
//   2. Next minifica el resultado con cssnano-simple (CssMinimizerPlugin).
//
// node --test scripts/test-css-backdrop-filter.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../apps/web");
const globalsCss = path.join(web, "app/globals.css");
const requireWeb = createRequire(path.join(web, "package.json"));
// Ni @tailwindcss/node ni postcss son dependencias directas de apps/web: se
// resuelven desde el paquete que los usa en el build, para probar esa version.
const { compile, optimize } = createRequire(requireWeb.resolve("@tailwindcss/postcss"))("@tailwindcss/node");
const postcss = createRequire(requireWeb.resolve("next"))("postcss");
const porDefecto = (modulo) => modulo.default ?? modulo;
const cssnanoSimple = porDefecto(requireWeb("next/dist/compiled/cssnano-simple"));
const postcssScss = porDefecto(requireWeb("next/dist/compiled/postcss-scss"));

// Las utilidades con las que la app desenfoca (git grep backdrop-blur en
// apps/web). Pasan por el mismo Lightning CSS que las reglas escritas a mano.
const UTILIDADES_BACKDROP = [
  "backdrop-blur",
  "backdrop-blur-sm",
  "backdrop-blur-md",
  "backdrop-blur-lg",
  "backdrop-blur-xl",
  "backdrop-blur-[10px]",
];

async function cssDeProduccion() {
  const compilador = await compile(readFileSync(globalsCss, "utf8"), {
    base: path.dirname(globalsCss),
    onDependency: () => {},
  });
  const { code } = optimize(compilador.build(UTILIDADES_BACKDROP), { minify: true });
  // El mismo plugin, opciones y parser que CssMinimizerPlugin de Next 16.
  const { css } = await postcss([cssnanoSimple({ colormin: false }, postcss)]).process(code, {
    from: undefined,
    parser: postcssScss,
  });
  return css;
}

// Cada regla que declara backdrop-filter, con sus dos versiones por propiedad.
function reglasConBackdrop(css) {
  const reglas = [];
  postcss.parse(css).walkRules((regla) => {
    const valores = {};
    regla.walkDecls(/^(-webkit-)?backdrop-filter$/, (declaracion) => {
      valores[declaracion.prop] = declaracion.value;
    });
    if (Object.keys(valores).length === 0) return;
    const contexto = [];
    for (let padre = regla.parent; padre && padre.type !== "root"; padre = padre.parent) {
      if (padre.type === "atrule") contexto.unshift(`@${padre.name} ${padre.params}`);
    }
    reglas.push({
      donde: [...contexto, regla.selector].join(" "),
      condicional: contexto.some((c) => /^@(media|supports|container)\b/.test(c)),
      // Sin las barras de escape: .backdrop-blur-\[10px\] -> .backdrop-blur-[10px]
      selectores: regla.selectors.map((s) => s.trim().replace(/\\/g, "")),
      valores,
    });
  });
  return reglas;
}

const reglas = reglasConBackdrop(await cssDeProduccion());

function assertDosVersiones({ donde, valores }) {
  assert.ok(
    "backdrop-filter" in valores,
    `${donde}: el CSS compilado solo trae ${JSON.stringify(valores)}; Chromium ignora -webkit-backdrop-filter`,
  );
  assert.ok("-webkit-backdrop-filter" in valores, `${donde}: falta -webkit-backdrop-filter (Safari antes de 18)`);
  assert.equal(valores["backdrop-filter"], valores["-webkit-backdrop-filter"], donde);
}

test(".glass, .regresar-flotante y .vidrio llegan con backdrop-filter sin prefijo", () => {
  for (const selector of [".glass", ".regresar-flotante", ".vidrio"]) {
    const regla = reglas.find((r) => !r.condicional && r.selectores.includes(selector));
    assert.ok(regla, `${selector} no aparece con backdrop-filter en el CSS compilado`);
    assertDosVersiones(regla);
  }
});

test("las utilidades backdrop-blur de Tailwind llegan con las dos versiones", () => {
  for (const clase of UTILIDADES_BACKDROP) {
    const regla = reglas.find((r) => r.selectores.includes(`.${clase}`));
    assert.ok(regla, `.${clase} no aparece con backdrop-filter en el CSS compilado`);
    assertDosVersiones(regla);
  }
});

test("toda regla con backdrop-filter conserva las dos versiones con el mismo valor", () => {
  // Incluye el `none` de prefers-reduced-transparency y prefers-contrast: si
  // a Chromium le falta, conserva el desenfoque aunque la persona pida quitarlo.
  for (const regla of reglas) assertDosVersiones(regla);
});
