/**
 * Publicar un texto legal es agregar un archivo y un renglón. Si falta uno de los dos, el
 * texto no se puede enseñar y nadie se entera hasta que alguien lo abre.
 */
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { TEXTOS_LEGALES, textoLegal } from "@vicino/shared";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { compararTextos, textosDeLaWeb } from "../../../../scripts/lib/textos-legales.mjs";
import { WEB } from "../../lib/pruebas/cargar-real";
import { cargarTextoLegal } from "./cargar-texto";

const TODOS = [
  ...TEXTOS_LEGALES.terminos.map((texto) => ({ documento: "terminos" as const, ...texto })),
  ...TEXTOS_LEGALES.aviso.map((texto) => ({ documento: "aviso" as const, ...texto })),
];

test("cada renglón tiene su archivo y cada archivo su renglón", () => {
  const archivos = readdirSync(path.join(WEB, "components/legal/textos")).sort();
  assert.deepEqual(archivos, TODOS.map(({ documento, version }) => `${documento}-${version}.tsx`).sort());
});

test("cada texto se abre y dice su versión y su fecha", async () => {
  for (const { documento, version, actualizado } of TODOS) {
    // La base solo admite dos números con un punto.
    assert.match(version, /^[0-9]+\.[0-9]+$/, `${documento} ${version}`);
    const Texto = await cargarTextoLegal(documento, version);
    const texto = renderToStaticMarkup(createElement(Texto, { version, actualizado })).replace(/<[^>]+>/g, "");
    assert.ok(texto.includes(`Versión ${version}`), `${documento} ${version} no dice su versión`);
    assert.ok(texto.includes(`Última actualización: ${actualizado}`), `${documento} ${version} no dice su fecha`);
  }
});

test("van del más viejo al más nuevo y ninguno se repite", () => {
  for (const [documento, textos] of Object.entries(TEXTOS_LEGALES)) {
    const versiones = textos.map(({ version }) => version);
    const enOrden = [...new Set(versiones)].sort((a, b) => a.localeCompare(b, "es", { numeric: true }));
    assert.deepEqual(versiones, enOrden, documento);
  }
});

test("solo se encuentra un texto por su documento y su versión exactos", () => {
  const [terminos] = TEXTOS_LEGALES.terminos;
  assert.equal(textoLegal("terminos", terminos.version), terminos);
  for (const [documento, version] of [["terminos", "0.0"], ["terminos", ""], ["contrato", terminos.version], ["toString", terminos.version]] as const) {
    assert.equal(textoLegal(documento, version), undefined, `${documento} ${version}`);
  }
});

test("los guiones que revisan producción leen la misma lista", () => {
  assert.deepEqual(textosDeLaWeb(), {
    terminos: TEXTOS_LEGALES.terminos.map(({ version }) => version),
    aviso: TEXTOS_LEGALES.aviso.map(({ version }) => version),
  });
  const conDos = `export const TEXTOS_LEGALES: Tipo = {
  terminos: [
    { version: "7.1", actualizado: "ayer" },
    // { version: "7.9", actualizado: "nunca" },
    { version: "7.2", actualizado: "hoy" },
  ],
  aviso: [{ version: "8.4", actualizado: "ayer" }],
};`;
  assert.deepEqual(textosDeLaWeb(conDos), { terminos: ["7.1", "7.2"], aviso: ["8.4"] });
  assert.throws(() => textosDeLaWeb("export const OTRA_COSA = {};"), /No encontré los textos de «terminos»/);
});

test("la revisión contra la base: falta el que vale, falta el anunciado, y lo que sobra no estorba", () => {
  const fila = (documento: string, version: string, vigente: boolean) => ({ documento, version, vigente });
  const web = { terminos: ["7.1", "7.2"], aviso: ["8.4"] };
  const faltan = (filas: object[]) => compararTextos(web, filas).filter(({ bien }) => !bien).map(({ texto }) => texto);

  // La web ya trae la 7.2 y la base todavía no la nombra: así empieza un cambio.
  assert.deepEqual(faltan([fila("terminos", "7.1", true), fila("aviso", "8.4", true)]), []);
  assert.deepEqual(faltan([fila("terminos", "7.2", false), fila("terminos", "7.1", true), fila("aviso", "8.4", true)]), []);
  // Manda la más nueva de las que ya valen.
  assert.deepEqual(faltan([fila("terminos", "7.2", true), fila("terminos", "0.9", true), fila("aviso", "8.4", true)]), []);

  const [anunciado = "", ...resto] = faltan([fila("terminos", "7.1", true), fila("aviso", "8.5", false), fila("aviso", "8.4", true)]);
  assert.match(anunciado, /^aviso: 8\.5 está anunciado y la web no lo trae/);
  assert.deepEqual(resto, []);
  assert.match(faltan([fila("terminos", "7.3", true), fila("terminos", "7.2", true), fila("aviso", "8.4", true)])[0] ?? "", /^terminos: 7\.3 vale hoy y la web no lo trae/);
  assert.match(faltan([fila("terminos", "7.1", true)])[0] ?? "", /^aviso: la base no tiene NINGUNA versión vigente/);
});
