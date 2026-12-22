/**
 * La inicial del círculo sin foto es un carácter entero.
 *
 * `nombre[0]` y `charAt(0)` parten un emoji por la mitad. El servidor manda esa
 * mitad como «�», el navegador tiene otra cosa, y React da el error 418
 * (VICINO-WEB-1) y pinta la página otra vez.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal, WEB } from "../pruebas/cargar-real";
import { inicialDeNombre } from "./inicial-de-nombre";

test("la inicial es el primer carácter entero, en mayúscula", () => {
  const casos: Array<[nombre: string | null | undefined, inicial: string]> = [
    ["🌮 Tacos Lupita", "🌮"],
    ["  ana", "A"],
    ["óscar", "Ó"],
    ["3 Hermanos", "3"],
    ["   ", "?"],
    [null, "?"],
    [undefined, "?"],
  ];
  for (const [nombre, inicial] of casos) assert.equal(inicialDeNombre(nombre), inicial, String(nombre));
  assert.equal(inicialDeNombre("", ""), "", "quien llama decide qué sale sin nombre");
});

test("el avatar sin foto llega al navegador como lo escribió el servidor", async () => {
  const { UserAvatar } = await cargarReal<{ UserAvatar: ComponentType<{ name: string }> }>("components/ui/user-avatar.tsx");
  const html = renderToStaticMarkup(createElement(UserAvatar, { name: "🌮 Tacos Lupita" }));
  assert.equal(Buffer.from(html, "utf8").toString("utf8"), html, "medio emoji no sobrevive al viaje");
  assert.match(html, /<span>🌮<\/span>/);
});

/** Las formas de cortar a mano. Comparar, o volver a unir con `+ s.slice(1)`, no parte nada y no cuenta. */
const A_MANO = [
  /\.charAt\(0\)(?!\.to(?:Locale)?UpperCase\([^)]*\) \+| [!=]==)/,
  /\[0\]\??\.toUpperCase\(\)/,
  /\[0\] \?\? "[^"]*"\)\.toUpperCase\(\)/,
  /(?<![=$])\{[\w.?]+\[0\]\}/,
];

test("ninguna pantalla corta la inicial a mano", () => {
  const cortes = ["app", "components", "lib"]
    .flatMap((carpeta) => readdirSync(path.join(WEB, carpeta), { recursive: true, encoding: "utf8" })
      .map((ruta) => `${carpeta}/${ruta.replaceAll("\\", "/")}`))
    .filter((ruta) => /\.tsx?$/.test(ruta) && !/\.test\.tsx?$/.test(ruta))
    .flatMap((ruta) => readFileSync(path.join(WEB, ruta), "utf8").split("\n")
      .flatMap((linea, i) => (A_MANO.some((forma) => forma.test(linea)) ? [`${ruta}:${i + 1}`] : [])));
  assert.deepEqual(cortes, [], "usa inicialDeNombre()");
});
