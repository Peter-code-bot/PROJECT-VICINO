/**
 * Lo compilado tiene que poder leerlo el Safari de iOS 15.4: un iPhone 6s o 7 se quedo en iOS 15.8.
 * Con una sintaxis que no conoce, el navegador tira el archivo entero: la pagina se ve y ningun
 * boton responde. A Next se le dice hasta donde bajar en «browserslist» (apps/web/package.json),
 * pero eso no alcanza a un paquete que ya venga compilado asi; por eso se mira el resultado.
 *
 * node scripts/test-navegadores-viejos.mjs [carpeta]   (por omision, apps/web/.next/static/chunks)
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

/** La sintaxis que llego despues de iOS 15.4 y donde esta. */
function sintaxisNueva(codigo) {
  const halladas = [];
  const mirar = (nodo) => {
    if (ts.isClassStaticBlockDeclaration(nodo)) halladas.push(["static {} (iOS 16.4)", nodo.pos]);
    if (ts.isRegularExpressionLiteral(nodo)) {
      if (/\(\?<[=!]/.test(nodo.text)) halladas.push(["expresion que mira hacia atras (iOS 16.4)", nodo.pos]);
      if (/\/[a-z]*v[a-z]*$/.test(nodo.text)) halladas.push(["expresion con la marca v (iOS 17)", nodo.pos]);
    }
    ts.forEachChild(nodo, mirar);
  };
  mirar(ts.createSourceFile("compilado.js", codigo, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS));
  return halladas;
}

// Antes de creerle a un resultado limpio: que si las reconoce, y que no confunde lo que si se puede.
assert.deepEqual(sintaxisNueva("class A{static{this.x=1}};a=/(?<!b)c/u;d=/[\\p{L}]/v").map(([cual]) => cual.split(" (")[0]),
  ["static {}", "expresion que mira hacia atras", "expresion con la marca v"]);
assert.deepEqual(sintaxisNueva("class A{static #x=1;static y=2;#z(){return this?.y??1}};a=/(?<nombre>b)/dgu;c=d/e/v"), []);

const raiz = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const carpeta = path.resolve(process.argv[2] ?? path.join(raiz, "apps/web/.next/static/chunks"));
const archivos = readdirSync(carpeta, { recursive: true, encoding: "utf8" }).filter((archivo) => archivo.endsWith(".js"));
assert.ok(archivos.length > 0, `No hay nada compilado en ${carpeta}`);

const malos = archivos.flatMap((archivo) => {
  const codigo = readFileSync(path.join(carpeta, archivo), "utf8");
  return sintaxisNueva(codigo).map(([cual, donde]) => `${archivo}: ${cual} · ${codigo.slice(Math.max(0, donde - 60), donde + 80).replace(/\s+/g, " ")}`);
});
for (const malo of malos) console.error(`FALLA ${malo}`);
assert.equal(malos.length, 0, "El Safari de iOS 15.4 no puede leer estos archivos");
console.log(`PASA: los ${archivos.length} archivos compilados se leen en Safari desde iOS 15.4`);
