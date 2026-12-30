/**
 * Un iPhone 6s o 7 se quedó en iOS 15.8, y un 8 o un X en iOS 16.7. Una sintaxis que su Safari no
 * conoce tumba el archivo entero, y con él todos los botones; una función que no tiene, la pantalla
 * que la llama. Lo que ya quedó compilado lo mira scripts/test-navegadores-viejos.mjs en la CI.
 */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { getSupportedBrowsers } from "next/dist/build/get-supported-browsers";
import { WEB } from "./pruebas/cargar-real";

test("la compilación llega hasta el Safari de iOS 15.4, que es también el mínimo de la app", () => {
  const navegadores = getSupportedBrowsers(WEB, false);
  for (const navegador of ["ios_saf 15.4", "safari 15.4"]) assert.ok(navegadores.includes(navegador), `${navegador} no está en ${navegadores}`);
  const minimos = readFileSync(path.join(WEB, "ios/App/App.xcodeproj/project.pbxproj"), "utf8").match(/IPHONEOS_DEPLOYMENT_TARGET = [\d.]+/g);
  assert.deepEqual([...new Set(minimos)], ["IPHONEOS_DEPLOYMENT_TARGET = 15.4"], "antes de 15.4, Safari no lee los estilos y la página sale en blanco y negro");
});

/** Con la versión de iOS en que llegó cada una. */
const NO_LAS_TIENE = [
  ["AbortSignal.any (17.4)", /\bAbortSignal\.any\b/],
  ["AbortSignal.timeout (16)", /\bAbortSignal\.timeout\b/],
  ["Promise.withResolvers (17.4)", /\bPromise\.withResolvers\b/],
  ["Array.fromAsync (16.4)", /\bArray\.fromAsync\b/],
  ["Object.groupBy (17.4)", /\b(?:Object|Map)\.groupBy\b/],
  ["URL.canParse (17)", /\bURL\.canParse\b/],
  ["toSorted y las demás que copian (16)", /\.(?:toSorted|toReversed|toSpliced)\(/],
  ["requestSubmit (16)", /\.requestSubmit\(/],
  // Safari 15.4 si lo trae; un WebView de Android sin actualizar, no (Chrome 100). Tiraba toda lectura (VICINO-WEB-2B).
  ["throwIfAborted (Chrome 100)", /\.throwIfAborted\(/],
  ["una expresión que mira hacia atrás (16.4)", /\(\?<[=!]/],
] as const;

/** Imports y re-exports de valor; los `import type` no llegan al navegador. */
const IMPORTA = /^\s*(?:import|export)\s+(?!type\b)(?:[\w*{][^;"']*?\sfrom\s*)?["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/gm;

function resolver(desde: string, especificador: string): string | null {
  const base = especificador.startsWith("@/")
    ? path.join(WEB, especificador.slice(2))
    : especificador.startsWith(".") ? path.resolve(path.dirname(desde), especificador) : null;
  if (!base) return null;
  return [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), path.join(base, "index.tsx")]
    .find((ruta) => /\.tsx?$/.test(ruta) && existsSync(ruta) && statSync(ruta).isFile()) ?? null;
}

const directiva = (codigo: string) => /^\s*(?:(?:\/\/.*|\/\*[\s\S]*?\*\/)\s*)*["'](use client|use server)["']/.exec(codigo)?.[1];
const sinComentarios = (codigo: string) => codigo.replace(/\/\*[\s\S]*?\*\/|(?<![:"'`])\/\/.*$/gm, "");

/** Lo que corre en el navegador: cada «use client» y todo lo que importa, hasta una acción de servidor. */
function archivosDelNavegador(): Map<string, string> {
  const vistos = new Map<string, string>();
  const pendientes = ["app", "components", "hooks", "lib"]
    .flatMap((carpeta) => readdirSync(path.join(WEB, carpeta), { recursive: true, encoding: "utf8" })
      .map((archivo) => path.join(WEB, carpeta, archivo)))
    .filter((ruta) => /\.tsx?$/.test(ruta) && !/\.test\.tsx?$/.test(ruta))
    .filter((ruta) => directiva(readFileSync(ruta, "utf8")) === "use client");
  for (let ruta = pendientes.pop(); ruta; ruta = pendientes.pop()) {
    if (vistos.has(ruta)) continue;
    const codigo = readFileSync(ruta, "utf8");
    if (directiva(codigo) === "use server") continue;
    vistos.set(ruta, codigo);
    for (const [, estatico, dinamico] of codigo.matchAll(IMPORTA)) {
      const destino = resolver(ruta, (estatico ?? dinamico)!);
      if (destino) pendientes.push(destino);
    }
  }
  return new Map([...vistos].map(([ruta, codigo]) => [path.relative(WEB, ruta).replaceAll("\\", "/"), codigo]));
}

const navegador = archivosDelNavegador();

test("lo que corre en el navegador no llama nada que ese Safari no tenga", () => {
  // Sin «use client» propio: solo se encuentran siguiendo los imports.
  for (const archivo of ["lib/comunidades/media.ts", "lib/media/prepare-product-video.ts", "lib/navigation/retorno-comunidad.ts"]) {
    assert.ok(navegador.has(archivo), `el recorrido no llegó a ${archivo}`);
  }
  const hallados = [...navegador].flatMap(([archivo, codigo]) => {
    const limpio = sinComentarios(codigo);
    return NO_LAS_TIENE.filter(([, patron]) => patron.test(limpio)).map(([nombre]) => `${archivo}: ${nombre}`);
  });
  assert.deepEqual(hallados.sort(), []);
});

test("quien marca algo con `inert` trae el respaldo, que en Safari 15.4 el atributo solo no hace nada", () => {
  const marcan = [...navegador].filter(([archivo, codigo]) => archivo !== "lib/respaldo-de-inert.ts" && /\binert\b/.test(sinComentarios(codigo)));
  assert.ok(marcan.length > 0, "el recorrido no encontró a nadie");
  assert.deepEqual(marcan.filter(([, codigo]) => !codigo.includes('import "@/lib/respaldo-de-inert";')).map(([archivo]) => archivo), []);
  assert.match(readFileSync(path.join(WEB, "app/globals.css"), "utf8"), /^\[inert\] \{\s*pointer-events: none;/m, "ahí se quitan los toques");
});
