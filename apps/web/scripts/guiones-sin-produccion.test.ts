/**
 * Un guion que abre la app no puede ir a la de verdad porque a alguien se le olvido decir a cual, y lo que
 * check-nav-webkit.mjs busca en la barra tiene que existir: no corre en la CI, y si no se quedaria viejo en silencio.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = path.resolve(AQUI, "../../..");
const leer = (relativa: string): string => readFileSync(path.join(RAIZ, relativa), "utf8");

/** `|| 'https://vicinomarket.com'`, `= "https://www.vicinomarket.com"` o `leer("--url", "https://…")`. */
const PRODUCCION_POR_DEFECTO = /(?:\|\||\?\?|=|,)\s*["'`]https?:\/\/(?:www\.)?vicinomarket\.com\/?[^"'`]*["'`]/;

test("la regla ve las formas de poner produccion por defecto, y no los ejemplos de uso", () => {
  for (const linea of [
    "const BASE = process.env.E2E_BASE || 'https://vicinomarket.com';",
    "const BASE_POR_DEFECTO = 'https://vicinomarket.com';",
    'const url = leer("--url", "https://www.vicinomarket.com/api/webhooks/meta");',
  ]) assert.match(linea, PRODUCCION_POR_DEFECTO);
  for (const linea of [" *   E2E_BASE=https://vicinomarket.com node scripts/staging/x.mjs", "const BASE = process.env.E2E_BASE || 'http://localhost:3100';"]) {
    assert.doesNotMatch(linea, PRODUCCION_POR_DEFECTO);
  }
});

// smoke-produccion.mjs no entra: revisar produccion es su trabajo, y solo lee.
test("ningun guion que abre la app va a produccion si no se le dice", () => {
  const guiones = [
    ...readdirSync(path.join(RAIZ, "scripts/staging")).map((f) => `scripts/staging/${f}`),
    ...readdirSync(AQUI).map((f) => `apps/web/scripts/${f}`),
    "scripts/meta-simular-webhook.mjs",
    "scripts/verificar-rate-limit.mjs",
    "scripts/whatsapp-simular-webhook.mjs",
  ].filter((f) => /\.(?:mjs|cjs|ts)$/.test(f) && !f.endsWith(".test.ts"));
  assert.ok(guiones.length > 20, "no se encontraron los guiones");
  assert.deepEqual(guiones.filter((f) => PRODUCCION_POR_DEFECTO.test(leer(f))), []);
});

test("lo que check-nav-webkit busca en la barra existe", () => {
  const guion = leer("apps/web/scripts/check-nav-webkit.mjs");
  const [, barra, vidrio] = /const VIDRIO = '\.([\w-]+) \.([\w-]+)';/.exec(guion) ?? [];
  assert.ok(barra && vidrio, "no dice que busca");
  assert.match(leer("apps/web/components/layout/bottom-nav.tsx"), new RegExp(`className="${barra}"`));
  assert.match(leer("apps/web/node_modules/glisse/dist/styles.css"), new RegExp(`^\\.${vidrio} \\{`, "m"));
});
