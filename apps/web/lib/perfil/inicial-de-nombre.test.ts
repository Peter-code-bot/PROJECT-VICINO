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

/** El principio de un texto: s[0], s.at(0), s.charAt(0), s.slice(0, 1) o s.substring(0, 1), y también las dos primeras letras. */
const CORTE = String.raw`(?:\[0\]|\.(?:at|charAt)\(0\)|\.(?:slice|substring)\(0, [12]\))`;
/** Lo que puede seguirle sin cambiar lo que se ve: `!`, un paréntesis o un respaldo como `?? "?"`. */
const RESPALDO = String.raw`(?:!|\)| (?:\?\?|\|\|) "[^"]*")*`;
/** Comparar, o volver a unir con `+ s.slice(1)`, no parte nada y no cuenta. */
const SIN_PARTIR = String.raw`(?! [!=]==|[!?]?\.to(?:Locale)?UpperCase\([^)]*\) \+ [\w.?!]+\.(?:slice|substring)\(1\))`;

/** Las formas de cortar a mano, línea por línea. Lo demás de `CORTE` también sirve para el primero de una lista. */
const A_MANO = [
  // De algo que solo puede ser un texto.
  String.raw`\.charAt\(0\)${SIN_PARTIR}`,
  String.raw`(?:nombre|name|titulo|title)(?:\([^()]*\))?(?:\.trim\(\))?\??\.?${CORTE}${SIN_PARTIR}`,
  // En mayúscula. `Array.from` ya separa por caracteres enteros.
  String.raw`${CORTE}(?<!Array\.from\(.*)${SIN_PARTIR}${RESPALDO}\??\.to(?:Locale)?UpperCase\(`,
  // Pintado tal cual. Lo que sale de una llamada con datos, como `split(" ")`, puede ser una lista.
  String.raw`(?<![=$])\{(?:[\w.?!]|\(\))*${CORTE}${RESPALDO}\}`,
  // La de cada palabra.
  String.raw`${CORTE}\)[^;]*\.join\(""\)`,
].map((forma) => new RegExp(forma, "i"));

const COMENTARIO = /^\s*(?:\*|\/[/*])/;
const cortaLaInicial = (linea: string) => !COMENTARIO.test(linea) && A_MANO.some((forma) => forma.test(linea));

test("ninguna pantalla corta la inicial a mano", () => {
  const cortes = ["app", "components", "lib"]
    .flatMap((carpeta) => readdirSync(path.join(WEB, carpeta), { recursive: true, encoding: "utf8" })
      .map((ruta) => `${carpeta}/${ruta.replaceAll("\\", "/")}`))
    .filter((ruta) => /\.tsx?$/.test(ruta) && !/\.test\.tsx?$/.test(ruta))
    .flatMap((ruta) => readFileSync(path.join(WEB, ruta), "utf8").split("\n")
      .flatMap((linea, i) => (cortaLaInicial(linea) ? [`${ruta}:${i + 1}`] : [])));
  assert.deepEqual(cortes, [], "usa inicialDeNombre()");
});

test("la guardia distingue la inicial cortada de lo que no parte nada", () => {
  for (const linea of [
    "<b>{apodo[0]}</b>",
    "<b>{apodo.trim().at(0)}</b>",
    '<b>{apodo?.slice(0, 1) || "?"}</b>',
    "apodo?.[0]?.toUpperCase()",
    '(apodo[0] ?? "?").toUpperCase()',
    "apodo.at(0)!.toUpperCase()",
    'apodo.substring(0, 1).toLocaleUpperCase("es")',
    "<Circulo letra={apodo.charAt(0)} />",
    'apodo.charAt(0).toUpperCase() + "."',
    "const inicial = perfil.nombre?.[0];",
    "const inicial = publicProfileName(perfil)[0];",
    "<Circulo letra={displayName.trim().slice(0, 1)} />",
    'apodo.split(" ").map((palabra) => palabra[0]).join("")',
    "const iniciales = nombre.slice(0, 2);",
    "<b>{apodo.slice(0, 2)}</b>",
    "apodo.trim().substring(0, 2).toUpperCase()",
  ]) assert.ok(cortaLaInicial(linea), linea);

  for (const linea of [
    "mes.charAt(0).toUpperCase() + mes.slice(1)",
    "nombre[0].toUpperCase() + nombre.slice(1)",
    "nombre[0]!.toUpperCase() + nombre.slice(1)",
    "cat.nombre.charAt(0).toUpperCase() + cat.nombre.slice(1)",
    '<p>Hola, {nombre.split(" ")[0]}</p>',
    'apodo.charAt(0) === "@"',
    'nombre[0] !== "@"',
    'Array.from(apodo)[0]?.toLocaleUpperCase("es")',
    "<Foto src={fotos[0]} />",
    "`Falta ${partes[0]}.`",
    "const portada = fotos.at(0);",
    "{fotos.slice(0, 1).map(pintar)}",
    "{etiquetas.slice(0, 2).map(pintar)}",
    "Number(hora.slice(0, 2)) * 60",
    'filas.map((fila) => fila[0]).join(", ")',
    "// nombre[0] parte un emoji",
  ]) assert.ok(!cortaLaInicial(linea), linea);
});
