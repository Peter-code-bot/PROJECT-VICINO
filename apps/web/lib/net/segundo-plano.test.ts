/** Lo que la app pide sola va por una ruta: ni espera a las acciones ni las detiene, y si no contestan se corta. */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, mock, test } from "node:test";
import ts from "typescript";
import { esAccionDeOtraVersion } from "../accion-de-otra-version";
import { cargarReal, WEB } from "../pruebas/cargar-real";

afterEach(() => mock.timers.reset());

/** Los mensajes de antes, con una red que hace lo que diga `contesta`. */
async function anteriores(contesta: () => Promise<Response>) {
  const pedidos: Array<{ ruta: string; metodo: string; cuerpo: unknown }> = [];
  const fetch = (ruta: string, { method, body, signal }: { method: string; body: string; signal: AbortSignal }) => new Promise<Response>((listo, falla) => {
    pedidos.push({ ruta, metodo: method, cuerpo: JSON.parse(body) });
    signal.addEventListener("abort", () => falla(signal.reason));
    contesta().then(listo, falla);
  });
  const { enSegundoPlano } = await cargarReal<typeof import("./segundo-plano")>("lib/net/segundo-plano.ts", { globales: { fetch } });
  return { pedidos, pedir: () => enSegundoPlano("getMessagesBefore")("c1", "2026-09-25T10:00:00Z", 30) };
}

test("pide a la ruta de esa acción, con sus datos en orden, y devuelve lo que conteste", async () => {
  const dicho = { items: [], nextCursor: null, error: "Espera un momento." };
  const { pedidos, pedir } = await anteriores(async () => Response.json(dicho));
  assert.deepEqual(await pedir(), dicho);
  assert.deepEqual(pedidos, [{ ruta: "/api/segundo-plano/getMessagesBefore", metodo: "POST", cuerpo: ["c1", "2026-09-25T10:00:00Z", 30] }]);
});

test("si no contestan en 15 segundos se corta, y lanza", async () => {
  const { pedir } = await anteriores(() => new Promise(() => {}));
  mock.timers.enable({ apis: ["setTimeout"] });
  let quedo = "esperando";
  const intento = pedir().then(() => { quedo = "contestó"; }, (error: unknown) => { quedo = (error as Error).name; });
  mock.timers.tick(14_999);
  await new Promise((listo) => setImmediate(listo));
  assert.equal(quedo, "esperando");
  mock.timers.tick(1);
  await intento;
  assert.equal(quedo, "AbortError");
});

test("sin red, o si la ruta falla, lanza: no se confunde con una respuesta", async () => {
  await assert.rejects((await anteriores(async () => { throw new TypeError("Failed to fetch"); })).pedir(), TypeError);
  for (const estado of [403, 500]) {
    await assert.rejects((await anteriores(async () => Response.json({}, { status: estado }))).pedir(), (error: Error) => {
      assert.match(error.message, new RegExp(` ${estado}$`));
      assert.equal(esAccionDeOtraVersion(error), false);
      return true;
    });
  }
});

test("si el servidor no la conoce, la pantalla ofrece actualizar, como con una acción", async () => {
  await assert.rejects((await anteriores(async () => new Response(null, { status: 404 }))).pedir(), esAccionDeOtraVersion);
});

// ─── Ninguna vuelve a llamarse como acción ───────────────────────────────

const RUTA = "app/api/segundo-plano/[accion]/route.ts";
/** Las nombra para que Next las registre en todas las pantallas; no llama a ninguna. */
const EN_TODAS = "lib/net/acciones-en-todas.ts";
const leer = (archivo: string) => ts.createSourceFile(archivo, readFileSync(path.join(WEB, archivo), "utf8"), ts.ScriptTarget.Latest);

/** De qué archivo de apps/web se trata, dicho con «@/» o desde donde se importa. */
function deQueArchivo(desde: string, modulo: string): string | null {
  if (modulo.startsWith("@/")) return modulo.slice(2);
  return modulo.startsWith(".") ? path.posix.join(path.posix.dirname(desde), modulo) : null;
}

/** Lo que un archivo trae de otros y existe al correr: por nombre, o todo («*») si no dice cuál. Los tipos no cuentan. */
function importadoPor(archivo: string): string[] {
  const traido: string[] = [];
  const anotar = (modulo: ts.Expression | undefined, nombres: string[]) => {
    const origen = modulo && ts.isStringLiteralLike(modulo) ? deQueArchivo(archivo, modulo.text) : null;
    if (origen) traido.push(...nombres.map((nombre) => `${origen}#${nombre}`));
  };
  const mirar = (nodo: ts.Node): void => {
    if (ts.isImportDeclaration(nodo) && nodo.importClause && !nodo.importClause.isTypeOnly) {
      const lista = nodo.importClause.namedBindings;
      if (lista && ts.isNamedImports(lista)) anotar(nodo.moduleSpecifier, lista.elements.filter((e) => !e.isTypeOnly).map((e) => (e.propertyName ?? e.name).text));
      else anotar(nodo.moduleSpecifier, ["*"]);
    } else if (ts.isExportDeclaration(nodo) && nodo.moduleSpecifier && !nodo.isTypeOnly) {
      const lista = nodo.exportClause;
      if (lista && ts.isNamedExports(lista)) anotar(nodo.moduleSpecifier, lista.elements.filter((e) => !e.isTypeOnly).map((e) => (e.propertyName ?? e.name).text));
      else anotar(nodo.moduleSpecifier, ["*"]);
    } else if (ts.isCallExpression(nodo) && nodo.expression.kind === ts.SyntaxKind.ImportKeyword) {
      anotar(nodo.arguments[0], ["*"]);
    }
    ts.forEachChild(nodo, mirar);
  };
  mirar(leer(archivo));
  return traido;
}

test("lo que va por la ruta no lo llama ninguna pantalla como acción", () => {
  const acciones = importadoPor(RUTA).filter((cual) => !cual.startsWith("lib/net/"));
  // Las que salen en todas las pantallas, y la de los mensajes de antes.
  for (const nombre of ["getTotalUnreadChats", "getTotalUnreadNotifications", "getMessagesBefore"]) {
    assert.ok(acciones.some((cual) => cual.endsWith(`#${nombre}`)), `${nombre} ya no va por la ruta`);
  }
  // Tampoco un archivo de servidor: ninguno lo necesita, y así no hay que saber cuál acaba en el navegador.
  const vedadas = new Set([...acciones, ...acciones.map((cual) => cual.replace(/#.*/, "#*"))]);
  const archivos = ["app", "components", "hooks", "lib"]
    .flatMap((carpeta) => readdirSync(path.join(WEB, carpeta), { recursive: true, encoding: "utf8" }).map((archivo) => `${carpeta}/${archivo.replaceAll("\\", "/")}`))
    .filter((archivo) => /\.tsx?$/.test(archivo) && !/\.test\.tsx?$/.test(archivo) && archivo !== RUTA && archivo !== EN_TODAS);
  assert.ok(archivos.length > 500, `solo encontré ${archivos.length} archivos`);
  const llamadas = archivos.flatMap((archivo) => importadoPor(archivo).filter((cual) => vedadas.has(cual)).map((cual) => `${archivo} trae ${cual}`));
  assert.deepEqual(llamadas, []);
});
