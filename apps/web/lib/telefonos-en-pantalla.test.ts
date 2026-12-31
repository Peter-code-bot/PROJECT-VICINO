/**
 * Un telefono escrito como texto repinta la pagina en el iPhone.
 *
 * Safari lo convierte en enlace mientras lee el HTML, antes de que React tome la
 * pagina. React encuentra un <a> que el servidor no mando, da el error 418
 * (VICINO-WEB-1) y lo pinta todo otra vez. Lo que ya es un enlace no lo toca:
 * disallowTelephoneNumberParsing, en HTMLTreeBuilder.cpp de WebKit.
 *
 * Solo mira lo que esta escrito en el codigo, no lo que escribe la gente.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import ts from "typescript";
import { WEB } from "./pruebas/cargar-real";

/** 800 835 4324, (222) 123 45 67, 222.123.4567, 222 1234567, 55 1234 5678, (55)12345678, 2221234567 o +522221234567. */
const TELEFONO = /(?<!\d)(?:521?)?(?:\d{10}|(?:\d{3}(?:\) ?|[ .-])\d{3}|\d{2}(?:\) ?|[ .-])\d{4})[ .-]?\d{2}[ .-]?\d{2})(?!\d)/;

/** Las lineas con un telefono que Safari convertiria en enlace. */
function telefonosSueltos(codigo: string): number[] {
  const arbol = ts.createSourceFile("pantalla.tsx", codigo, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const buscar = (nodo: ts.Node): number[] => {
    if (ts.isJsxElement(nodo) && ["a", "Link"].includes(nodo.openingElement.tagName.getText())) return [];
    if (!ts.isJsxText(nodo)) return nodo.getChildren(arbol).flatMap(buscar);
    const sitio = nodo.text.search(TELEFONO);
    return sitio < 0 ? [] : [arbol.getLineAndCharacterOfPosition(nodo.pos + sitio).line + 1];
  };
  return buscar(arbol);
}

test("ninguna pantalla lleva un telefono fuera de un enlace", () => {
  const sueltos = ["app", "components"]
    .flatMap((carpeta) => readdirSync(path.join(WEB, carpeta), { recursive: true, encoding: "utf8" })
      .map((ruta) => `${carpeta}/${ruta.replaceAll("\\", "/")}`))
    .filter((ruta) => ruta.endsWith(".tsx"))
    .flatMap((ruta) => telefonosSueltos(readFileSync(path.join(WEB, ruta), "utf8")).map((linea) => `${ruta}:${linea}`));
  assert.deepEqual(sueltos, [], 'escribe el telefono como enlace: <a href="tel:8008354324">800 835 4324</a>');
});

test("la guardia distingue el telefono suelto del que ya es enlace", () => {
  const casos: Array<[nombre: string, jsx: string, lineas: number[]]> = [
    ["suelto", "<p>\n  Tel. 800 835 4324.\n</p>", [2]],
    ["con lada de dos cifras", "<p>55 1234 5678</p>", [1]],
    ["sin espacios", "<p>Llama al 2221234567</p>", [1]],
    ["con la lada entre paréntesis", "<p>Tel. (222) 123 4567</p>", [1]],
    ["con la lada de dos cifras entre paréntesis", "<p>(55) 1234 5678</p>", [1]],
    ["con puntos", "<p>222.123.4567</p>", [1]],
    ["con el final de dos en dos", "<p>222 123 45 67</p>", [1]],
    ["con lada de dos cifras y el final de dos en dos", "<p>55 1234 56 78</p>", [1]],
    ["con el prefijo de México, todo junto", "<p>+522221234567</p>", [1]],
    ["con el prefijo viejo de los celulares", "<p>+5212221234567</p>", [1]],
    ["con el número sin partir", "<p>222 1234567</p>", [1]],
    ["con la lada entre paréntesis y todo junto", "<p>(55)12345678 o (222)1234567</p>", [1]],
    ["en un enlace", '<p>Tel. <a href="tel:8008354324">800 835 4324</a>.</p>', []],
    ["en negritas dentro de un enlace", '<a href="tel:8008354324"><b>800 835 4324</b></a>', []],
    ["de ejemplo en un campo", '<input placeholder="222 123 4567" />', []],
    ["una fecha y un precio", "<p>2026-12-22, de 100 a 2000 pesos</p>", []],
    ["una fecha con hora, un periodo y unas coordenadas", "<p>22.12.2026 10:30, de 2025 a 2026, 19.0413, -98.2062</p>", []],
    ["números más largos", "<p>1234 5678 9012 3456 y 123456789012345678</p>", []],
  ];
  for (const [nombre, jsx, lineas] of casos) {
    assert.deepEqual(telefonosSueltos(`export const p = () => ${jsx};`), lineas, nombre);
  }
});
