/**
 * Los iconos de lucide-react que usa la app, tal como los pinta la version
 * instalada.
 *
 * Los fallos que esto vigila al subir lucide-react:
 *  - Un icono importado que el paquete ya no trae (en la 1.0 salieron los de
 *    marcas). Aqui sale la lista entera, con el archivo y la linea de cada uno.
 *  - Un icono que deja de pintarse como el repo da por hecho: sin la clase que
 *    buscan las pruebas y los scripts de navegador (svg.lucide-map-pin), con
 *    otro tamano o grosor de serie, o sin respetar className, size,
 *    strokeWidth, aria-hidden y aria-label, que es lo que la app les pasa.
 *  - Un dibujo que cambia sin que nadie lo mire. iconos-lucide.huella.json
 *    guarda una huella del trazo de cada icono usado: su diff es la lista de
 *    los que cambian.
 *
 * Con otra version instalada, la prueba de la huella falla hasta rehacerla:
 *   cd apps/web && HUELLA_LUCIDE=escribir node --import tsx --test lib/iconos-lucide.test.ts
 * Antes de subir conviene rehacerla tambien con la version vieja, para que
 * entren los iconos importados desde la ultima vez: uno que no esta en la
 * huella solo sale como aviso, y despues no hay con que compararlo.
 *
 * Solo lee imports por nombre (`import { X, Y as Z, type T } from`), tambien
 * de subrutas y reexportados. Un `import * as`, un import() o un require()
 * fallan aqui: no se puede saber que iconos toman.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { WEB } from "./pruebas/cargar-real";

const PAQUETE = "lucide-react";
const RAIZ = path.resolve(WEB, "..", "..");
const ARCHIVO_HUELLA = path.join(__dirname, "iconos-lucide.huella.json");
const requireWeb = createRequire(path.join(WEB, "package.json"));

/** Donde hay codigo que importa el paquete o busca sus clases. */
const CARPETAS = ["apps/web", "packages", "scripts"];
const CARPETAS_FUERA: ReadonlySet<string> = new Set(["node_modules", "android", "ios", "public", "dist", "out", "build"]);
const ES_CODIGO = /\.(?:[cm]?[jt]s|[jt]sx)$/;

/** Exportaciones del paquete que no son un icono que se pueda pintar sin mas. */
const NO_SON_ICONOS: ReadonlySet<string> = new Set([
  "Icon", "DynamicIcon", "LucideProvider", "createLucideIcon", "dynamicIconImports", "iconNames", "icons", "useLucideContext",
]);

interface Importado {
  /** El paquete o una subruta suya. */
  de: string;
  /** El nombre que exporta el paquete, no el alias que le ponga el archivo. */
  nombre: string;
  soloTipo: boolean;
  donde: string;
}

interface Lectura {
  importados: Importado[];
  /** Sitios que toman algo del paquete de una forma que no dice que nombres. */
  ilegibles: string[];
  /** Clases lucide-<nombre> escritas en textos y expresiones regulares. */
  clases: string[];
}

const esDelPaquete = (nodo: ts.Node | undefined): nodo is ts.StringLiteral =>
  nodo !== undefined && ts.isStringLiteral(nodo) && (nodo.text === PAQUETE || nodo.text.startsWith(`${PAQUETE}/`));

const CLASE = /(?<![\w-])lucide-[a-z0-9]+(?:-[a-z0-9]+)*/g;
const clasesEn = (texto: string): string[] => (texto.match(CLASE) ?? []).filter((clase) => clase !== PAQUETE);

/** Lo que un archivo toma del paquete y las clases de icono que nombra. */
function leer(ruta: string, codigo: string): Lectura {
  if (ruta.endsWith(".css")) return { importados: [], ilegibles: [], clases: clasesEn(codigo) };
  const arbol = ts.createSourceFile(ruta, codigo, ts.ScriptTarget.Latest, true);
  const lectura: Lectura = { importados: [], ilegibles: [], clases: [] };

  const visitar = (nodo: ts.Node): void => {
    const donde = () => `${ruta}:${arbol.getLineAndCharacterOfPosition(nodo.getStart(arbol)).line + 1}`;
    if (ts.isImportDeclaration(nodo) && esDelPaquete(nodo.moduleSpecifier)) {
      const de = nodo.moduleSpecifier.text;
      const clausula = nodo.importClause;
      const enlaces = clausula?.namedBindings;
      if (clausula?.name || (enlaces && ts.isNamespaceImport(enlaces))) lectura.ilegibles.push(donde());
      if (clausula && enlaces && ts.isNamedImports(enlaces)) {
        for (const el of enlaces.elements) {
          const soloTipo = clausula.isTypeOnly || el.isTypeOnly;
          // Los tipos de una subruta no se saben comprobar aqui.
          if (soloTipo && de !== PAQUETE) lectura.ilegibles.push(donde());
          else lectura.importados.push({ de, nombre: (el.propertyName ?? el.name).text, soloTipo, donde: donde() });
        }
      }
      return;
    }
    if (ts.isExportDeclaration(nodo) && esDelPaquete(nodo.moduleSpecifier)) {
      const de = nodo.moduleSpecifier.text;
      const reexportados = nodo.exportClause;
      if (!reexportados || !ts.isNamedExports(reexportados)) lectura.ilegibles.push(donde());
      else {
        for (const el of reexportados.elements) {
          const soloTipo = nodo.isTypeOnly || el.isTypeOnly;
          if (soloTipo && de !== PAQUETE) lectura.ilegibles.push(donde());
          else lectura.importados.push({ de, nombre: (el.propertyName ?? el.name).text, soloTipo, donde: donde() });
        }
      }
      return;
    }
    if (ts.isCallExpression(nodo) && esDelPaquete(nodo.arguments[0])) {
      const llamada = nodo.expression;
      if (llamada.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(llamada) && llamada.text === "require")) {
        lectura.ilegibles.push(donde());
      }
    }
    // Las clases solo cuentan escritas en un texto o en una expresion regular:
    // un comentario que nombre un icono no busca nada.
    if (ts.isStringLiteralLike(nodo) || ts.isTemplateLiteralToken(nodo) || ts.isRegularExpressionLiteral(nodo) || ts.isJsxText(nodo)) {
      lectura.clases.push(...clasesEn(nodo.text));
    }
    ts.forEachChild(nodo, visitar);
  };
  visitar(arbol);
  return lectura;
}

/** Los archivos de codigo y de estilos del repo, desde su raiz. */
function fuentes(): string[] {
  const listar = (carpeta: string): string[] =>
    readdirSync(path.join(RAIZ, carpeta), { withFileTypes: true }).flatMap((entrada) => {
      if (entrada.name.startsWith(".") || CARPETAS_FUERA.has(entrada.name)) return [];
      const ruta = `${carpeta}/${entrada.name}`;
      if (entrada.isDirectory()) return listar(ruta);
      return ES_CODIGO.test(entrada.name) || entrada.name.endsWith(".css") ? [ruta] : [];
    });
  return CARPETAS.flatMap(listar);
}

interface Repo {
  importados: Importado[];
  ilegibles: string[];
  /** Clase que se busca -> archivos que la buscan. */
  clases: Map<string, string[]>;
}

function leerRepo(): Repo {
  const repo: Repo = { importados: [], ilegibles: [], clases: new Map() };
  const estaPrueba = path.relative(RAIZ, __filename).replaceAll("\\", "/");
  for (const ruta of fuentes()) {
    if (ruta === estaPrueba) continue;
    const codigo = readFileSync(path.join(RAIZ, ruta), "utf8");
    if (!codigo.includes("lucide-")) continue;
    const lectura = leer(ruta, codigo);
    repo.importados.push(...lectura.importados);
    repo.ilegibles.push(...lectura.ilegibles);
    for (const clase of new Set(lectura.clases)) repo.clases.set(clase, [...(repo.clases.get(clase) ?? []), ruta]);
  }
  return repo;
}

/** Lo que exporta de verdad el paquete o una subruta suya. */
function exportados(de: string): Record<string, unknown> {
  return requireWeb(de) as Record<string, unknown>;
}

const manifiesto = requireWeb(`${PAQUETE}/package.json`) as { version: string; types?: string; typings?: string };

/** Los nombres que exporta el .d.ts de entrada del paquete, tipos incluidos. */
function tiposExportados(): Set<string> {
  const carpeta = path.dirname(requireWeb.resolve(`${PAQUETE}/package.json`));
  const archivo = path.join(carpeta, manifiesto.types ?? manifiesto.typings ?? "index.d.ts");
  const arbol = ts.createSourceFile(archivo, readFileSync(archivo, "utf8"), ts.ScriptTarget.Latest, false);
  const nombres = new Set<string>();
  for (const sentencia of arbol.statements) {
    if (ts.isExportDeclaration(sentencia) && sentencia.exportClause && ts.isNamedExports(sentencia.exportClause)) {
      for (const el of sentencia.exportClause.elements) nombres.add(el.name.text);
      continue;
    }
    // `export declare const X`, `export type X`, `export interface X`...
    if (!ts.canHaveModifiers(sentencia) || !ts.getModifiers(sentencia)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
    const declaradas = ts.isVariableStatement(sentencia) ? sentencia.declarationList.declarations : [sentencia];
    for (const declarada of declaradas) {
      const nombre = (declarada as { name?: ts.Node }).name;
      if (nombre && ts.isIdentifier(nombre)) nombres.add(nombre.text);
    }
  }
  return nombres;
}

interface Pintado {
  atributos: Map<string, string>;
  clases: string[];
  /** Lo que va dentro del <svg>: el dibujo. */
  trazo: string;
}

/** Pinta un icono como lo hace el servidor y separa sus atributos de su dibujo. */
function pintar(nombre: string, props: Record<string, unknown> = {}): Pintado {
  const icono = exportados(PAQUETE)[nombre] as ComponentType<Record<string, unknown>> | undefined;
  assert.ok(icono, `${nombre} no esta en ${PAQUETE} ${manifiesto.version}`);
  const html = renderToStaticMarkup(createElement(icono, props));
  const partes = /^<svg((?:\s+[\w:-]+="[^"]*")*)\s*>([\s\S]*)<\/svg>$/.exec(html);
  assert.ok(partes, `${nombre} no pinta un <svg> con sus atributos: ${html.slice(0, 160)}`);
  const atributos = new Map<string, string>();
  for (const [, clave = "", valor = ""] of (partes[1] ?? "").matchAll(/([\w:-]+)="([^"]*)"/g)) {
    assert.ok(!atributos.has(clave), `${nombre} repite el atributo ${clave}`);
    atributos.set(clave, valor);
  }
  const trazo = partes[2] ?? "";
  assert.ok(trazo.startsWith("<") && !trazo.includes("<svg"), `${nombre} no pinta un solo dibujo: ${html.slice(0, 160)}`);
  return { atributos, clases: (atributos.get("class") ?? "").split(" ").filter(Boolean), trazo };
}

/** Lo que lleva un icono al que no se le pasa nada. */
const DE_SERIE: Readonly<Record<string, string>> = {
  xmlns: "http://www.w3.org/2000/svg",
  width: "24",
  height: "24",
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  "stroke-width": "2",
  "stroke-linecap": "round",
  "stroke-linejoin": "round",
  "aria-hidden": "true",
};

const esClaseDeIcono = (clase: string) => /^lucide-[a-z0-9-]+$/.test(clase);

const repo = leerRepo();
const tipos = tiposExportados();

/** Un tipo importado sin la palabra `type`: no existe al ejecutar y no es un icono. */
const esSoloUnTipo = (nombre: string) => tipos.has(nombre) && exportados(PAQUETE)[nombre] === undefined;

/**
 * Los iconos que la app pinta: lo importado por su valor desde la entrada del
 * paquete. Los que el paquete no trae los cuenta la primera prueba; las demas
 * siguen con el resto.
 */
const iconosUsados = [...new Set(
  repo.importados
    .filter((i) => i.de === PAQUETE && !i.soloTipo && !NO_SON_ICONOS.has(i.nombre) && exportados(PAQUETE)[i.nombre] !== undefined)
    .map((i) => i.nombre),
)].sort();

test("todo lo que la app importa de lucide-react existe en el paquete instalado", (t) => {
  assert.ok(iconosUsados.length > 0, "no se encontro ningun icono importado: la prueba ya no esta leyendo el codigo");

  const existe = ({ de, nombre, soloTipo }: Importado): boolean => {
    if (soloTipo || (de === PAQUETE && esSoloUnTipo(nombre))) return tipos.has(nombre);
    try {
      return exportados(de)[nombre] !== undefined;
    } catch {
      return false;
    }
  };
  const faltan = repo.importados.filter((importado) => !existe(importado)).map((i) => `${i.nombre} de ${i.de} en ${i.donde}`);
  assert.deepEqual(
    { noEstanEnElPaquete: faltan, importadosSinNombre: repo.ilegibles },
    { noEstanEnElPaquete: [], importadosSinNombre: [] },
    `${PAQUETE} ${manifiesto.version} no trae lo que se importa, o se importa de una forma que no dice que iconos son`,
  );

  const archivos = new Set(repo.importados.map((i) => i.donde.replace(/:\d+$/, "")));
  t.diagnostic(`${PAQUETE} ${manifiesto.version}: ${iconosUsados.length} iconos en ${archivos.size} archivos`);
});

test("cada icono usado se pinta como el repo da por hecho", () => {
  for (const nombre of iconosUsados) {
    const deSerie = pintar(nombre);
    for (const [clave, valor] of Object.entries(DE_SERIE)) {
      assert.equal(deSerie.atributos.get(clave), valor, `${nombre}: ${clave} de serie`);
    }
    const deIcono = deSerie.clases.filter((clase) => clase !== "lucide");
    assert.ok(
      deSerie.clases.includes("lucide") && deIcono.length > 0 && deIcono.every(esClaseDeIcono),
      `${nombre}: clases de serie «${deSerie.clases.join(" ")}»`,
    );

    // Lo que la app les pasa: className casi siempre, size y strokeWidth en
    // algunos, aria-label en las palomitas del chat y en las insignias, y
    // data-selected-indicator en los filtros de busqueda.
    const conProps = pintar(nombre, {
      className: "h-4 w-4 clase-de-prueba",
      size: 31,
      strokeWidth: 1.25,
      "aria-label": "Etiqueta de prueba",
      "data-selected-indicator": true,
    });
    assert.deepEqual([...conProps.clases].sort(), [...deSerie.clases, "h-4", "w-4", "clase-de-prueba"].sort(), `${nombre}: className`);
    assert.equal(conProps.atributos.get("width"), "31", `${nombre}: size`);
    assert.equal(conProps.atributos.get("height"), "31", `${nombre}: size`);
    assert.equal(conProps.atributos.get("viewBox"), DE_SERIE.viewBox, `${nombre}: size no toca el viewBox`);
    assert.equal(conProps.atributos.get("stroke-width"), "1.25", `${nombre}: strokeWidth`);
    assert.equal(conProps.atributos.get("aria-label"), "Etiqueta de prueba", `${nombre}: aria-label`);
    assert.equal(conProps.atributos.get("aria-hidden"), undefined, `${nombre}: con aria-label no se esconde`);
    assert.equal(conProps.atributos.get("data-selected-indicator"), "true", `${nombre}: data-*`);
    assert.equal(conProps.trazo, deSerie.trazo, `${nombre}: las props no cambian el dibujo`);

    // aria-hidden llega escrito de las dos formas, y strokeWidth a veces sin valor.
    for (const escondido of ["true", true]) {
      const pintado = pintar(nombre, { "aria-hidden": escondido, strokeWidth: undefined, className: undefined });
      assert.equal(pintado.atributos.get("aria-hidden"), "true", `${nombre}: aria-hidden`);
      assert.equal(pintado.atributos.get("stroke-width"), DE_SERIE["stroke-width"], `${nombre}: strokeWidth sin valor`);
      assert.deepEqual([...pintado.clases].sort(), [...deSerie.clases].sort(), `${nombre}: className sin valor`);
    }
  }
});

test("las clases de icono que buscan las pruebas y los scripts las pinta un icono usado", (t) => {
  t.diagnostic(`clases buscadas: ${[...repo.clases.keys()].sort().join(", ") || "ninguna"}`);
  const pintados = iconosUsados.map((nombre) => ({ nombre, ...pintar(nombre) }));
  for (const [clase, archivos] of repo.clases) {
    const quienes = pintados.filter((pintado) => pintado.clases.includes(clase));
    assert.ok(quienes.length > 0, `ningun icono de la app lleva la clase ${clase}, que busca ${archivos.join(", ")}`);
    // Dos nombres del mismo icono valen (Home y House); dos dibujos, no.
    const dibujos = new Set(quienes.map((pintado) => pintado.trazo));
    assert.equal(dibujos.size, 1, `la clase ${clase} la llevan iconos distintos: ${quienes.map((q) => q.nombre).join(", ")}`);
  }
});

interface Huella {
  nota: string;
  paquete: string;
  version: string;
  /** Nombre con el que se importa -> huella de su dibujo. */
  iconos: Record<string, string>;
}

const huellaDe = (trazo: string): string => createHash("sha256").update(trazo).digest("hex").slice(0, 16);

test("el dibujo de cada icono usado es el de la huella guardada", (t) => {
  const actual: Huella = {
    nota: "La escribe lib/iconos-lucide.test.ts con HUELLA_LUCIDE=escribir. No se edita a mano.",
    paquete: PAQUETE,
    version: manifiesto.version,
    iconos: Object.fromEntries(iconosUsados.map((nombre) => [nombre, huellaDe(pintar(nombre).trazo)])),
  };
  if (process.env.HUELLA_LUCIDE === "escribir") {
    writeFileSync(ARCHIVO_HUELLA, `${JSON.stringify(actual, null, 2)}\n`);
    t.diagnostic(`huella de ${PAQUETE} ${actual.version} escrita: ${iconosUsados.length} iconos`);
    return;
  }

  const guardada = JSON.parse(readFileSync(ARCHIVO_HUELLA, "utf8")) as Huella;
  const cambian = iconosUsados.filter((nombre) => {
    const antes = guardada.iconos[nombre];
    return antes !== undefined && antes !== actual.iconos[nombre];
  });
  assert.deepEqual(
    { version: actual.version, cambianDeDibujo: cambian },
    { version: guardada.version, cambianDeDibujo: [] },
    "el paquete instalado no es el de la huella: rehazla con HUELLA_LUCIDE=escribir y revisa en su diff que iconos cambian de dibujo",
  );

  const sinHuella = iconosUsados.filter((nombre) => guardada.iconos[nombre] === undefined);
  if (sinHuella.length > 0) t.diagnostic(`sin huella todavia, entran al rehacerla: ${sinHuella.join(", ")}`);
});

test("la lectura reconoce cada forma de importar y cada clase buscada", () => {
  const codigo = [
    'import { Heart, Home as Casa, type LucideIcon } from "lucide-react";',
    'import type { LucideProps } from "lucide-react";',
    'import { DynamicIcon } from "lucide-react/dynamic";',
    'export { Star } from "lucide-react";',
    'import * as Todos from "lucide-react";',
    'import Paquete from "lucide-react";',
    'const tarde = import("lucide-react");',
    'const viejo = require("lucide-react/dynamicIconImports");',
    'import { Heart as OtroCorazon } from "otro-paquete";',
    "// .lucide-en-un-comentario no busca nada",
    'page.locator("button:has(svg.lucide-map-pin)");',
    "assert.match(html, /<svg[^>]*lucide-calendar/);",
    "const clase = `[&_.lucide-check-check]:hidden ${otra}`;",
    'const stub = { "lucide-react": {} };',
  ].join("\n");
  const lectura = leer("ejemplo.tsx", codigo);
  assert.deepEqual(
    lectura.importados.map(({ de, nombre, soloTipo }) => `${nombre}${soloTipo ? " (tipo)" : ""} de ${de}`),
    [
      "Heart de lucide-react",
      "Home de lucide-react",
      "LucideIcon (tipo) de lucide-react",
      "LucideProps (tipo) de lucide-react",
      "DynamicIcon de lucide-react/dynamic",
      "Star de lucide-react",
    ],
  );
  assert.deepEqual(lectura.ilegibles, ["ejemplo.tsx:5", "ejemplo.tsx:6", "ejemplo.tsx:7", "ejemplo.tsx:8"]);
  assert.deepEqual(lectura.clases, ["lucide-map-pin", "lucide-calendar", "lucide-check-check"]);
  assert.deepEqual(leer("ejemplo.css", ".tarjeta .lucide-heart { width: 22px }").clases, ["lucide-heart"]);
});
