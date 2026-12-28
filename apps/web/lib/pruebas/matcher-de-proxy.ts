/**
 * El matcher de proxy.ts como lo ve Next: leido del archivo, sin ejecutarlo, y
 * compilado con sus propias funciones, las que deciden en cada peticion si corre
 * el proxy.
 *
 * Son internas de Next, no API publica. Si una version las mueve, las pruebas que
 * usan esto fallan al cargar: es la señal para volver a comprobar el matcher, no
 * para borrarlas.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type * as TS from "typescript";
import { WEB } from "./cargar-real";

const requireWeb = createRequire(path.join(WEB, "package.json"));

export interface EntradaConCondicion {
  source: string;
  has?: Array<{ type: string; key?: string; value?: string }>;
}
export type EntradaDelMatcher = string | EntradaConCondicion;

/** Next lee config.matcher del arbol del archivo: solo entiende literales. */
function literal(ts: typeof TS, nodo: TS.Expression): unknown {
  if (ts.isStringLiteral(nodo)) return nodo.text;
  if (ts.isArrayLiteralExpression(nodo)) return nodo.elements.map((elemento) => literal(ts, elemento));
  if (ts.isObjectLiteralExpression(nodo)) {
    return Object.fromEntries(nodo.properties.map((propiedad) => {
      if (!ts.isPropertyAssignment(propiedad) || !ts.isIdentifier(propiedad.name)) {
        throw new Error("config.matcher solo puede llevar literales");
      }
      return [propiedad.name.text, literal(ts, propiedad.initializer)];
    }));
  }
  throw new Error(`config.matcher solo puede llevar literales, no «${nodo.getText()}»`);
}

export function matcherDeProxy(): EntradaDelMatcher[] {
  const ts = requireWeb("typescript") as typeof TS;
  const archivo = path.join(WEB, "proxy.ts");
  const fuente = ts.createSourceFile(archivo, readFileSync(archivo, "utf8"), ts.ScriptTarget.Latest, true);
  for (const sentencia of fuente.statements) {
    if (!ts.isVariableStatement(sentencia)) continue;
    for (const { name, initializer } of sentencia.declarationList.declarations) {
      if (!ts.isIdentifier(name) || name.text !== "config") continue;
      if (!initializer || !ts.isObjectLiteralExpression(initializer)) continue;
      const { matcher } = literal(ts, initializer) as { matcher?: EntradaDelMatcher[] };
      if (Array.isArray(matcher)) return matcher;
    }
  }
  throw new Error("proxy.ts no exporta config.matcher");
}

const { getMiddlewareMatchers } = requireWeb("next/dist/build/analysis/get-page-static-info.js") as {
  getMiddlewareMatchers(matcher: EntradaDelMatcher[], nextConfig: object): unknown[];
};
const { getMiddlewareRouteMatcher } = requireWeb("next/dist/shared/lib/router/utils/middleware-route-matcher.js") as {
  getMiddlewareRouteMatcher(matchers: unknown[]): (ruta: string, peticion: object, query: object) => boolean;
};
const { MiddlewareConfigInputSchema } = requireWeb("next/dist/build/segment-config/middleware/middleware-config.js") as {
  MiddlewareConfigInputSchema: { safeParse(config: unknown): { error?: { message: string } } };
};
const casa = getMiddlewareRouteMatcher(getMiddlewareMatchers(matcherDeProxy(), {}));

/** Lo que `next build` le reclama al matcher, con el mismo esquema con que lo revisa. Undefined si lo acepta. */
export function quejaDeNext(): string | undefined {
  return MiddlewareConfigInputSchema.safeParse({ matcher: matcherDeProxy() }).error?.message;
}

/** Si el proxy corre para esa direccion con esas cabeceras (en minusculas, como llegan a Node). */
export function correElProxy(ruta: string, cabeceras: Record<string, string> = {}): boolean {
  return casa(ruta, { headers: cabeceras }, {});
}
