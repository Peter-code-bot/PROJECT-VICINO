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

/** 800 835 4324, 55 1234 5678 o 2221234567. */
const TELEFONO = /(?<!\d)(\d{3}[ -]\d{3}[ -]|\d{2}[ -]\d{4}[ -]|\d{6})\d{4}(?!\d)/;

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
    ["en un enlace", '<p>Tel. <a href="tel:8008354324">800 835 4324</a>.</p>', []],
    ["en negritas dentro de un enlace", '<a href="tel:8008354324"><b>800 835 4324</b></a>', []],
    ["de ejemplo en un campo", '<input placeholder="222 123 4567" />', []],
    ["una fecha y un precio", "<p>2026-12-22, de 100 a 2000 pesos</p>", []],
  ];
  for (const [nombre, jsx, lineas] of casos) {
    assert.deepEqual(telefonosSueltos(`export const p = () => ${jsx};`), lineas, nombre);
  }
});
