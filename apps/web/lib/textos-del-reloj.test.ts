/**
 * «hace 5 minutos» no puede repintar la pagina.
 *
 * VICINO-WEB-1 («Hydration Error»): el servidor escribe «hace 5 minutos» y, si
 * el minuto cambia antes de que el telefono hidrate, React lee «hace 6
 * minutos», da el error 418 y tira el HTML del servidor para pintarlo todo otra
 * vez. Con suppressHydrationWarning, React se queda con el texto del servidor.
 *
 * Solo sirve en el elemento de HTML del que el texto cuelga directamente. Mas
 * arriba no hace nada, y en un componente depende de lo que haga con la prop.
 *
 * La prueba sigue variables y ayudantes por su nombre dentro de cada archivo. No
 * ve un texto que pasa por un objeto, por otra funcion o por una reasignacion.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import ts from "typescript";
import { WEB } from "./pruebas/cargar-real";

const FUNCION = "formatRelativeTime";

/** Textos del reloj que no salen de esa funcion: archivo -> variable que los lleva. */
const OTROS_TEXTOS: Readonly<Record<string, readonly string[]>> = {
  // home-session.tsx calcula «hace 3 h» y se lo pasa hecho.
  "components/home/store-post.tsx": ["when"],
  // «Podrás fundar en 25 min».
  "components/comunidades/comunidades-feed.tsx": ["falta"],
};

const FUERA: ReadonlySet<string> = new Set([
  // Pagina de servidor: el telefono recibe el texto hecho y no lo calcula.
  "app/(marketplace)/solicitudes/[id]/page.tsx",
  // El PR 143 reescribe esa fila: se arregla alli. Al unirlo, quitar esta linea.
  "app/(marketplace)/chat/chat-item-card.tsx",
]);

/** Si React perdona un texto distinto en el sitio donde cae este. */
function perdonado(llaves: ts.JsxExpression): boolean {
  const padre = llaves.parent;
  if (ts.isJsxAttribute(padre)) {
    // Un atributo distinto no da error. Pero la prop de un componente acaba
    // pintada donde el quiera, y desde aqui no se puede seguir.
    const etiqueta = padre.parent.parent.tagName.getText();
    return /^[a-z]/.test(etiqueta) || /^(title$|aria-)/.test(padre.name.getText());
  }
  if (!ts.isJsxElement(padre)) return false;
  const { tagName, attributes } = padre.openingElement;
  return /^[a-z]/.test(tagName.getText()) && attributes.properties.some(
    (atributo) => ts.isJsxAttribute(atributo) && atributo.name.getText() === "suppressHydrationWarning",
  );
}

/** Lo que devuelve una funcion, tambien desde un if, sin entrar en las que tenga dentro. */
function devueltos(nodo: ts.Node): ts.Node[] {
  if (ts.isReturnStatement(nodo)) return nodo.expression ? [nodo.expression] : [];
  return ts.isFunctionLike(nodo) ? [] : nodo.getChildren().flatMap(devueltos);
}

/** Si lo que vale esta expresion es un texto del reloj, o lo lleva dentro. */
function llevaReloj(valor: ts.Node | undefined, nombres: ReadonlySet<string>): boolean {
  if (!valor) return false;
  const alguno = (...partes: ReadonlyArray<ts.Node | undefined>): boolean => partes.some((parte) => llevaReloj(parte, nombres));
  if (ts.isIdentifier(valor)) return nombres.has(valor.text);
  if (ts.isParenthesizedExpression(valor) || ts.isPropertyAccessExpression(valor)) return alguno(valor.expression);
  if (ts.isTemplateExpression(valor)) return alguno(...valor.templateSpans.map((tramo) => tramo.expression));
  if (ts.isArrayLiteralExpression(valor)) return alguno(...valor.elements);
  // En `cuando && <b>…</b>`, `cuando ? a : b` y `cuando !== null`, `cuando` se mira pero no se pinta.
  if (ts.isConditionalExpression(valor)) return alguno(valor.whenTrue, valor.whenFalse);
  if (ts.isBinaryExpression(valor)) {
    const signo = valor.operatorToken.getText();
    return signo === "&&" ? alguno(valor.right) : ["+", "||", "??"].includes(signo) && alguno(valor.left, valor.right);
  }
  // Una funcion vale lo que devuelve: desde(fecha), useMemo(() => …), filas.map((f) => …).
  if (ts.isCallExpression(valor)) return alguno(valor.expression, ...valor.arguments.filter(ts.isArrowFunction));
  if (ts.isArrowFunction(valor) || ts.isFunctionDeclaration(valor)) return alguno(valor.body);
  if (ts.isBlock(valor)) return alguno(...devueltos(valor));
  return false;
}

/** Los nombres de una declaracion: `activa`, o `texto` y `setTexto` en `const [texto, setTexto]`. */
function nombresDe(nombre: ts.BindingName): string[] {
  if (ts.isIdentifier(nombre)) return [nombre.text];
  return nombre.elements.flatMap((parte) => (ts.isBindingElement(parte) ? nombresDe(parte.name) : []));
}

/** Suma las variables y funciones que llevan un texto del reloj: const activa = `Activa ${…}`. */
function nombresConReloj(nodos: readonly ts.Node[], conocidos: ReadonlySet<string>): ReadonlySet<string> {
  const nuevos = nodos.flatMap((nodo) => {
    if (ts.isVariableDeclaration(nodo) && llevaReloj(nodo.initializer, conocidos)) return nombresDe(nodo.name);
    return ts.isFunctionDeclaration(nodo) && nodo.name && llevaReloj(nodo, conocidos) ? [nodo.name.text] : [];
  });
  const todos = new Set([...conocidos, ...nuevos]);
  // Una variable puede salir de otra: se repite hasta que no aparece ninguna nueva.
  return todos.size === conocidos.size ? todos : nombresConReloj(nodos, todos);
}

/** Las lineas donde un texto del reloj puede repintar la pagina. */
function lineasSinPermiso(codigo: string, otros: readonly string[] = []): number[] {
  const arbol = ts.createSourceFile("pantalla.tsx", codigo, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const conHijos = (nodo: ts.Node): ts.Node[] => [nodo, ...nodo.getChildren(arbol).flatMap(conHijos)];
  const nodos = conHijos(arbol);
  const nombres = nombresConReloj(nodos, new Set([FUNCION, ...otros]));
  return nodos
    .filter(ts.isJsxExpression)
    .filter((llaves) => llevaReloj(llaves.expression, nombres) && !perdonado(llaves))
    .map((llaves) => arbol.getLineAndCharacterOfPosition(llaves.getStart()).line + 1);
}

test("cada texto del reloj cuelga de un elemento con suppressHydrationWarning", () => {
  const pantallas = ["app", "components"]
    .flatMap((carpeta) => readdirSync(path.join(WEB, carpeta), { recursive: true, encoding: "utf8" })
      .map((ruta) => `${carpeta}/${ruta.replaceAll("\\", "/")}`))
    .filter((ruta) => ruta.endsWith(".tsx") && !FUERA.has(ruta))
    .map((ruta) => ({ ruta, codigo: readFileSync(path.join(WEB, ruta), "utf8"), otros: OTROS_TEXTOS[ruta] ?? [] }))
    .filter(({ codigo, otros }) => otros.length > 0 || codigo.includes(`${FUNCION}(`));
  // Si la funcion cambia de nombre, esta prueba se quedaria sin nada que mirar.
  assert.ok(pantallas.length >= 10, `solo encontro ${pantallas.length} pantallas con textos del reloj`);

  const malas = pantallas.flatMap(({ ruta, codigo, otros }) => lineasSinPermiso(codigo, otros).map((linea) => `${ruta}:${linea}`));
  assert.deepEqual(malas, [], "calcula el texto en el elemento de HTML que lo pinta y ponle suppressHydrationWarning a ese elemento");
});

test("la guardia distingue donde sirve el permiso y donde no", () => {
  const conTexto = (jsx: string) => `(() => { const t = formatRelativeTime(f); return ${jsx}; })()`;
  const casos: Array<[nombre: string, codigo: string, malas: number]> = [
    ["en su elemento", "<p suppressHydrationWarning>Desde {formatRelativeTime(f)}</p>", 0],
    ["junto a un icono", "<p suppressHydrationWarning><Reloj />{f ? formatRelativeTime(f) : 'Reciente'}</p>", 0],
    ["en un atributo", "<p title={formatRelativeTime(f)}>Hoy</p>", 0],
    ["sin permiso", "<p>Desde {formatRelativeTime(f)}</p>", 1],
    ["un nivel mas arriba", "<p suppressHydrationWarning><b>{formatRelativeTime(f)}</b></p>", 1],
    ["en un componente", "<Boton suppressHydrationWarning>{formatRelativeTime(f)}</Boton>", 1],
    ["en un fragmento", "<>{formatRelativeTime(f)}</>", 1],
    ["por la prop de un componente", "<Celda valor={formatRelativeTime(f)} />", 1],
    ["por una variable, con permiso", conTexto("<p suppressHydrationWarning title={t}>{t}</p>"), 0],
    ["por una variable, sin permiso", conTexto("<p title={t}>{t}</p>"), 1],
    ["por dos variables", "(() => { const a = formatRelativeTime(f); const b = `Activa ${a}`; return <p>{b}</p>; })()", 1],
    ["por useMemo", "(() => { const t = useMemo(() => formatRelativeTime(f), [f]); return <p>{t}</p>; })()", 1],
    ["por un ayudante en una variable", "(() => { const t = (g) => formatRelativeTime(g); return <p>{t(f)}</p>; })()", 1],
    ["por un ayudante con nombre", "(() => { function t(g) { return formatRelativeTime(g); } return <p>{t(f)}</p>; })()", 1],
    ["por un ayudante con if", "(() => { function t(g) { if (g) { return formatRelativeTime(g); } return ''; } return <p>{t(f)}</p>; })()", 1],
    ["por useState", "(() => { const [t] = useState(() => formatRelativeTime(f)); return <p>{t}</p>; })()", 1],
    ["unido a otros textos", "<p>{[zona, formatRelativeTime(f)].filter(Boolean).join(' · ')}</p>", 1],
    // Lo que no pinta el texto no puede dar error: marcarlo pararia la CI de otros sin motivo.
    ["solo como condicion", conTexto("<div>{t && <p suppressHydrationWarning>{t}</p>}</div>"), 0],
    ["solo para comparar", conTexto("<Boton disabled={t !== null}>Ver</Boton>"), 0],
    ["solo como dependencia", conTexto("<ul>{useMemo(() => lista, [t])}</ul>"), 0],
    ["otra propiedad con ese nombre", conTexto("<div><b>{f.t}</b><p suppressHydrationWarning>{t}</p></div>"), 0],
    ["dentro de un efecto", "(() => { function P() { useEffect(() => { toast(formatRelativeTime(f)); }); return <p>Hoy</p>; } return P; })()", 0],
    ["al tocar un boton", "<Boton onClick={() => toast(formatRelativeTime(f))}>Ver</Boton>", 0],
  ];
  for (const [nombre, codigo, malas] of casos) {
    assert.equal(lineasSinPermiso(`export const p = () => ${codigo};`).length, malas, nombre);
  }
});
