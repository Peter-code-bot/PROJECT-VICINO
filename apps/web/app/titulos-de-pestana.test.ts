/**
 * El título de la pestaña lleva el nombre de la app una sola vez.
 *
 * El layout raíz le añade « — VICINO» al título de cada página, y muchas ya lo
 * escribían: se leía «Chat — VICINO — VICINO» en la pestaña, el historial y Google.
 * Una página que de verdad lo lleva en su nombre usa `title: { absolute: … }`.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { WEB } from "../lib/pruebas/cargar-real";

interface Titulo {
  donde: string;
  valor: ts.Expression;
}

/** Los `title` de `metadata` y `generateMetadata`; los de openGraph y twitter no llevan la plantilla. */
function titulosDe(archivo: string): Titulo[] {
  const fuente = ts.createSourceFile(archivo, readFileSync(path.join(WEB, archivo), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const titulos: Titulo[] = [];
  const buscar = (nodo: ts.Node) => {
    if (ts.isPropertyAssignment(nodo)) {
      const nombre = nodo.name.getText(fuente);
      if (nombre === "openGraph" || nombre === "twitter") return;
      if (nombre === "title") {
        const { line } = fuente.getLineAndCharacterOfPosition(nodo.getStart(fuente));
        titulos.push({ donde: `${archivo}:${line + 1}`, valor: nodo.initializer });
        return;
      }
    }
    ts.forEachChild(nodo, buscar);
  };
  for (const sentencia of fuente.statements) {
    if (ts.isFunctionDeclaration(sentencia) && sentencia.name?.text === "generateMetadata") buscar(sentencia);
    if (!ts.isVariableStatement(sentencia)) continue;
    for (const declaracion of sentencia.declarationList.declarations) {
      if (declaracion.name.getText(fuente) === "metadata") buscar(declaracion);
    }
  }
  return titulos;
}

const paginas = readdirSync(path.join(WEB, "app"), { recursive: true, encoding: "utf8" })
  .map((archivo) => `app/${archivo.replaceAll("\\", "/")}`)
  .filter((archivo) => /\/(page|layout)\.tsx$/.test(archivo) && archivo !== "app/layout.tsx");

test("el layout raíz pone el nombre de la app en todas las pestañas", () => {
  const [titulo] = titulosDe("app/layout.tsx");
  assert.match(titulo?.valor.getText() ?? "", /template: "%s — VICINO"/);
});

test("ninguna página lo escribe otra vez", () => {
  const titulos = paginas.flatMap(titulosDe);
  assert.ok(titulos.length > 60, `solo encontré ${titulos.length} títulos`);
  const repetidos = titulos.filter(({ valor }) => /VICINO/.test(valor.getText()) && !/^\{\s*absolute:/.test(valor.getText()));
  assert.deepEqual(repetidos.map(({ donde, valor }) => `${donde} ${valor.getText()}`), []);
});
