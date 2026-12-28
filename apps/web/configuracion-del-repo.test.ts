/**
 * Lo que se decide en archivos de configuracion y nadie ve romperse: que ramas
 * compila Vercel, cuantos PR abre Dependabot y que las pruebas de navegador que
 * nombra la CI sigan existiendo.
 */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const WEB = path.dirname(fileURLToPath(import.meta.url));
const leer = (relativa: string): string => readFileSync(path.join(WEB, relativa), "utf8").replace(/\r\n/g, "\n");

/** Como lo decide Vercel: sin regla se compila, y si varias aplican basta una en true. */
function compila(rama: string): boolean {
  const reglas = (JSON.parse(leer("vercel.json")) as { git?: { deploymentEnabled?: Record<string, boolean> } }).git?.deploymentEnabled ?? {};
  const aplican = Object.entries(reglas).filter(([patron]) => path.posix.matchesGlob(rama, patron)).map(([, valor]) => valor);
  return aplican.length === 0 || aplican.includes(true);
}

test("Vercel no compila las ramas de trabajo de Claude ni las de Dependabot", () => {
  for (const rama of ["noche28-h", "noche28-integracion", "claude/arreglo", "claude/a/b", "laptop/tanda-9", "dependabot/npm_and_yarn/types/node-26"]) {
    assert.equal(compila(rama), false, rama);
  }
});

test("Vercel sigue compilando master y las ramas del equipo", () => {
  for (const rama of ["master", "design", "feat/mapa", "fix/noche-en-el-mapa", "feat/claude/nombre"]) {
    assert.equal(compila(rama), true, rama);
  }
});

test("Dependabot no abre PR de versiones nuevas", () => {
  assert.match(leer("../../.github/dependabot.yml"), /^ {4}open-pull-requests-limit: 0$/m);
});

test("la CI encuentra cada prueba de navegador que nombra", () => {
  const configuraciones = [...readdirSync(WEB), ...readdirSync(path.join(WEB, "tests")).map((f) => `tests/${f}`)]
    .filter((f) => /playwright.*config\.ts$/.test(f));
  assert.ok(configuraciones.length >= 8, "no se encontraron las configuraciones");
  for (const configuracion of configuraciones) {
    for (const [, prueba] of leer(configuracion).matchAll(/["']([\w-]+\.spec\.ts)["']/g)) {
      assert.ok(existsSync(path.join(WEB, "tests", prueba!)), `${configuracion} nombra ${prueba}, que no existe`);
    }
  }

  const flujo = leer("../../.github/workflows/navegador.yml");
  const nombradas = /^ +playwright\.phases\.config\.ts (.+)$/m.exec(flujo)?.[1]?.split(" ") ?? [];
  assert.ok(nombradas.includes("phases-session") && nombradas.includes("phases-publication-map"), "faltan fases en navegador.yml");
  for (const prueba of nombradas) assert.ok(existsSync(path.join(WEB, "tests", `${prueba}.spec.ts`)), prueba);
  // Playwright da verde si encuentra una de dos: el propio flujo revisa que esten todas.
  assert.match(flujo, /if \[ ! -f "tests\/\$prueba\.spec\.ts" \]/);
});

test("si las pruebas de navegador se cuelgan, las capturas se guardan igual", () => {
  const flujo = leer("../../.github/workflows/navegador.yml");
  const trabajo = flujo.slice(flujo.indexOf("  aisladas:"), flujo.indexOf("  guiones:"));
  const delTrabajo = Number(/^ {4}timeout-minutes: (\d+)$/m.exec(trabajo)?.[1]);
  const delPaso = Number(/- name: Pintar y probar\n {8}timeout-minutes: (\d+)$/m.exec(trabajo)?.[1]);
  // Si se agota el tiempo del trabajo, queda cancelado y el paso de las capturas no corre.
  assert.ok(delPaso > 0 && delPaso + 2 <= delTrabajo, `paso ${delPaso}, trabajo ${delTrabajo}`);
});
