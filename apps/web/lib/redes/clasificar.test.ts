import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import ts from "typescript";
import { WEB, cargarReal } from "../pruebas/cargar-real";
import { CODIGO_HAY_QUE_RECONECTAR, mensajeParaUsuario } from "../whatsapp/presentacion";
import { ERRORES_DE_META, esDeLaLlave, motivoDeMeta, numeroQueExplica, sePasaSolo, type MotivoDeMeta } from "./clasificar";
import { mensajeParaUsuarioDeRed } from "./presentacion";

interface Renglon {
  motivo: MotivoDeMeta;
  codigos?: readonly number[];
  subcodigos?: readonly number[];
  sePasa?: true;
  deLaLlave?: true;
  /** Lo que lee la tienda en Instagram y Messenger, y en WhatsApp. Si falta es que no hay frase, y lee el número. */
  redes?: RegExp;
  whatsapp?: RegExp;
}

const LEE_EL_NUMERO = /no aceptó el mensaje \(código \d+\)/;

/** La lista otra vez, escrita a mano: si alguien la cambia, se nota aquí. */
const RENGLONES: readonly Renglon[] = [
  { motivo: "temporal", codigos: [1, 2, 1200, 131000, 131016, 133004], sePasa: true, redes: /tuvo un problema temporal/, whatsapp: /tuvo un error temporal/ },
  { motivo: "llave", codigos: [0, 102, 190], deLaLlave: true, redes: /no tiene permiso para contestar/, whatsapp: /token de acceso de WhatsApp expiró/ },
  { motivo: "permiso", codigos: [3, 10, 131005], subcodigos: [2018028, 2534041], deLaLlave: true, redes: /no tiene permiso para contestar/, whatsapp: /no tiene permiso para enviar/ },
  { motivo: "ventana", codigos: [131047], subcodigos: [2018065, 2018278, 2534022], redes: /más de 24 horas/, whatsapp: /más de 24 horas/ },
  { motivo: "persona", codigos: [230, 551], subcodigos: [1545041, 2018001, 2018108, 2534014], redes: /no puede entregarle mensajes a esa persona/ },
  { motivo: "su_pais", codigos: [130497], subcodigos: [2018336], redes: /reglas de privacidad de Europa y Japón/, whatsapp: /personas del país de este cliente/ },
  { motivo: "sin_whatsapp", codigos: [131026], whatsapp: /el número no tiene WhatsApp/ },
  { motivo: "sin_su_numero", codigos: [131062], whatsapp: /no muestra su número/ },
  { motivo: "su_propio_numero", codigos: [131021], whatsapp: /tu propio número/ },
  { motivo: "fuera_de_la_prueba", codigos: [131030], whatsapp: /destinatarios de prueba/ },
  {
    motivo: "ritmo", codigos: [4, 17, 32, 341, 613, 80001, 80002, 80006, 80007, 80008, 130429, 131057], subcodigos: [2534040], sePasa: true,
    redes: /demasiados mensajes en poco tiempo/, whatsapp: /está limitando los envíos/,
  },
  { motivo: "muy_seguido", codigos: [131056], sePasa: true, whatsapp: /un mensaje cada pocos segundos/ },
  { motivo: "calidad", codigos: [131048, 131049], whatsapp: /límites de calidad/ },
  { motivo: "sancion", codigos: [368, 131031], subcodigos: [1893063, 2534029], redes: /Meta frenó los mensajes de tu cuenta/, whatsapp: /restringida por Meta/ },
  { motivo: "cobro", codigos: [131042], whatsapp: /método de pago/ },
  { motivo: "sin_cuenta", codigos: [133010], subcodigos: [33], redes: /Meta no encuentra tu cuenta/, whatsapp: /no está conectado con Meta en este momento/ },
  { motivo: "sin_nombre", codigos: [131037], whatsapp: /El nombre que muestra tu número/ },
  { motivo: "sin_vincular", subcodigos: [2534077], deLaLlave: true, redes: /no pudo comprobar que tu Instagram y tu página de Facebook/ },
  { motivo: "otra_app", subcodigos: [2018300, 2534037], redes: /Otra herramienta conectada a tu cuenta/ },
  { motivo: "dato", codigos: [100], whatsapp: /un dato inválido/ },
  { motivo: "regreso", subcodigos: [36008] },
];

const DE_LA_LISTA: readonly number[] = Object.values(ERRORES_DE_META).flatMap(({ codigos = [], subcodigos = [] }) => [...codigos, ...subcodigos]);
/** Vecinos de los que sí están, y uno inventado. */
const DESCONOCIDOS = [5, 99, 189, 191, 199, 300, 80003, 80004, 131001, 999999];
/** Los dos códigos en los que Meta junta varias causas, y las separa con el subcódigo. El 33 solo lo da con el 100. */
const JUNTAN_CAUSAS = [10, 100] as const;
const losQueLoDan = (subcodigo: number): readonly number[] => (subcodigo === 33 ? [100] : JUNTAN_CAUSAS);
/** Lo que puede contestar Meta: cada código, y cada subcódigo con los que juntan varias causas. */
const RESPUESTAS: ReadonlyArray<readonly [codigo: number, subcodigo?: number]> = [
  ...Object.values(ERRORES_DE_META).flatMap(({ codigos = [], subcodigos = [] }) => [
    ...codigos.map((codigo) => [codigo] as const), ...subcodigos.flatMap((subcodigo) => JUNTAN_CAUSAS.map((codigo) => [codigo, subcodigo] as const)),
  ]),
  ...[...DESCONOCIDOS, 200, 299].map((codigo) => [codigo] as const),
];

const REDES = ["instagram", "messenger", "whatsapp"] as const;
const PARTES_QUE_MANDAN = Promise.all([
  cargarReal<typeof import("./cofre")>("lib/redes/cofre.ts"),
  cargarReal<typeof import("./graph")>("lib/redes/graph.ts"),
  cargarReal<typeof import("../whatsapp/graph")>("lib/whatsapp/graph.ts"),
]);

/** Se contesta un chat con la llave de una tienda, y Meta lo rechaza siempre con lo mismo. */
async function rechazado(red: (typeof REDES)[number], status: number, code: number, error_subcode?: number) {
  const [{ Llave }, deRedes, deWhatsApp] = await PARTES_QUE_MANDAN;
  const visto = { llamadas: 0, rechazos: 0 };
  const cliente = {
    token: new Llave(`EAAfalsa${randomBytes(24).toString("hex")}`),
    version: "v27.0",
    baseUrl: "https://graph.test",
    fetch: (async () => (visto.llamadas++, Response.json({ error: { message: "sintetico", code, error_subcode } }, { status }))) as typeof fetch,
    tienda: { prueba: () => "prueba", rechazada: async () => (visto.rechazos++, CODIGO_HAY_QUE_RECONECTAR) },
  };
  const r = red === "whatsapp"
    ? await deWhatsApp.enviarTextoWhatsApp(cliente, { phoneNumberId: "123456789012345", waId: "5215512345678", texto: "Hola", idPropio: "22222222-2222-4222-8222-222222222222" })
    : await deRedes.enviarTextoDeRed(cliente, { red, paginaId: "100200300400500", contactoId: "8000000000000001", texto: "Hola" });
  assert.ok(!r.ok);
  return { ...visto, codigo: r.codigo, sinConfirmar: r.sinConfirmar, lee: r.mensajeUsuario };
}

for (const { motivo, codigos = [], subcodigos = [], sePasa = false, deLaLlave = false, redes = LEE_EL_NUMERO, whatsapp = LEE_EL_NUMERO } of RENGLONES) {
  test(`${motivo}: ${[...codigos, ...subcodigos].join(", ")}`, () => {
    for (const numero of [...codigos, ...subcodigos]) {
      assert.deepEqual([motivoDeMeta(numero), sePasaSolo(numero), esDeLaLlave(numero)], [motivo, sePasa, deLaLlave], String(numero));
      for (const red of ["instagram", "messenger"] as const) assert.match(mensajeParaUsuarioDeRed(red, numero), redes, String(numero));
      assert.match(mensajeParaUsuario(numero), whatsapp, String(numero));
    }
    for (const subcodigo of subcodigos) for (const codigo of losQueLoDan(subcodigo)) assert.equal(numeroQueExplica(codigo, subcodigo), subcodigo, "explica más que el código");
    for (const codigo of codigos) assert.equal(numeroQueExplica(10, codigo), 10, "como subcódigo no quiere decir eso");
  });
}

test("la lista no tiene más que esos renglones, y cada número está una sola vez", () => {
  const deAqui = RENGLONES.map(({ motivo, codigos, subcodigos }) => [motivo, { ...(codigos && { codigos }), ...(subcodigos && { subcodigos }) }]);
  assert.deepEqual(ERRORES_DE_META, Object.fromEntries(deAqui));
  assert.equal(new Set(DE_LA_LISTA).size, DE_LA_LISTA.length);
});

test("de 200 a 299 es un permiso en las tres redes, menos el 230, que es de esa persona", () => {
  for (const codigo of [200, 201, 210, 229, 231, 299]) {
    assert.deepEqual([motivoDeMeta(codigo), esDeLaLlave(codigo)], ["permiso", true], String(codigo));
    assert.match(mensajeParaUsuarioDeRed("messenger", codigo), /no tiene permiso para contestar/);
    assert.match(mensajeParaUsuario(codigo), /no tiene permiso para enviar/);
  }
  assert.deepEqual([motivoDeMeta(230), esDeLaLlave(230)], ["persona", false]);
});

test("un subcódigo solo cuenta si está en la lista: Meta usa del 1 al 99 para el error 1, y no son esos códigos", async () => {
  assert.deepEqual([numeroQueExplica(10, 99), numeroQueExplica(1, 4), numeroQueExplica(100, 200)], [10, 1, 100]);
  // El 33 sí está, pero es de los que Meta también usa con el 1.
  assert.deepEqual([numeroQueExplica(100, 33), numeroQueExplica(1, 33), numeroQueExplica(10, 33), numeroQueExplica(null, 33)], [33, 1, 10, null]);
  assert.deepEqual([numeroQueExplica(100), numeroQueExplica(100, null), numeroQueExplica(null, 2018001), numeroQueExplica(null)], [100, 100, 2018001, null]);
  const r = await rechazado("messenger", 500, 1, 4);
  assert.deepEqual([r.codigo, r.sinConfirmar], [1, true], "pudo haber salido");
});

test("lo que Meta junta en el 10 y en el 100 lo lee la tienda por su subcódigo, que es el que se guarda", async () => {
  for (const [codigo, subcodigo, lee] of [
    [10, 2534077, "Meta no pudo comprobar que tu Instagram y tu página de Facebook estén vinculados. Revisa que lo estén y que tengas activada la verificación en dos pasos."],
    [10, 2018336, "Por las reglas de privacidad de Europa y Japón, Meta no dejó salir este mensaje. Intenta contestarle desde Instagram."],
    [100, 33, "Meta no encuentra tu cuenta de Instagram, o VICINO ya no tiene permiso para usarla. Avisa al equipo de VICINO."],
    [100, 2534014, "Instagram no puede entregarle mensajes a esa persona: quizá te bloqueó o cerró su cuenta."],
    [100, 2534029, "Meta frenó los mensajes de tu cuenta. Revisa los avisos en Instagram."],
  ] as const) {
    const r = await rechazado("instagram", 400, codigo, subcodigo);
    assert.deepEqual([r.codigo, r.lee, r.sinConfirmar, r.rechazos], [subcodigo, lee, false, 0], `${codigo}/${subcodigo}`);
  }
});

test("de lo que le pasa a su número o a su cliente en WhatsApp, la tienda lee qué hacer", async () => {
  for (const [codigo, lee] of [
    [130497, "WhatsApp no permite que tu negocio le escriba a personas del país de este cliente. Contáctalo por otro medio."],
    [131037, "El nombre que muestra tu número de WhatsApp no está aprobado por Meta. Cámbialo en WhatsApp Manager."],
    [131057, "WhatsApp está limitando los envíos de este número en este momento. Intenta en un momento."],
    [133004, "WhatsApp tuvo un error temporal. Intenta de nuevo en un momento."],
    [133010, "Tu WhatsApp no está conectado con Meta en este momento. Espera unos minutos e intenta de nuevo; si sigue igual, avisa al equipo de VICINO."],
  ] as const) {
    const r = await rechazado("whatsapp", 400, codigo);
    assert.deepEqual([r.codigo, r.lee, r.sinConfirmar, r.rechazos], [codigo, lee, false, 0], String(codigo));
  }
  // El 33 quiere decir lo mismo como código que junto al 100, y es el que se guarda.
  for (const [codigo, subcodigo] of [[33, undefined], [100, 33]] as const) {
    const r = await rechazado("whatsapp", 400, codigo, subcodigo);
    assert.deepEqual([r.codigo, r.lee], [
      33, "Tu WhatsApp no está conectado con Meta en este momento. Espera unos minutos e intenta de nuevo; si sigue igual, avisa al equipo de VICINO.",
    ], `${codigo}/${subcodigo ?? ""}`);
  }
});

test("solo el 190 tira la llave de una tienda: con ningún otro, esté o no en la lista, se le pide volver a conectar", async () => {
  for (const red of REDES) {
    for (const [codigo, subcodigo] of RESPUESTAS) {
      const r = await rechazado(red, 401, codigo, subcodigo);
      const cual = `${red} ${codigo}/${subcodigo ?? ""}`;
      assert.deepEqual([r.llamadas, r.rechazos, r.codigo === CODIGO_HAY_QUE_RECONECTAR], codigo === 190 ? [2, 1, true] : [1, 0, false], cual);
      // Con los mensajes apagados también la manda a «Mis redes», pero a ver cómo se prenden.
      const aVerComoSePrenden = red === "instagram" && subcodigo === 2534041;
      assert.equal(/Mis redes|conectar/.test(r.lee), codigo === 190 || aVerComoSePrenden, `${cual}: ${r.lee}`);
    }
  }
});

test("lo que no está en la lista no se da por nada: la persona lee el número. Los propios tampoco son de Meta", () => {
  for (const codigo of DESCONOCIDOS) {
    assert.deepEqual([motivoDeMeta(codigo), sePasaSolo(codigo), esDeLaLlave(codigo)], ["otro", false, false], String(codigo));
    assert.equal(mensajeParaUsuarioDeRed("instagram", codigo), `Instagram no aceptó el mensaje (código ${codigo}).`);
    assert.equal(mensajeParaUsuario(codigo), `WhatsApp no aceptó el mensaje (código ${codigo}).`);
  }
  for (const propio of [null, -1, -2, -3, -4, -5, -6]) assert.deepEqual([motivoDeMeta(propio), sePasaSolo(propio), esDeLaLlave(propio)], ["otro", false, false], String(propio));
});

test("con un 5xx, el mensaje queda sin confirmar solo si el error es pasajero", async () => {
  const pasajeros = new Set(RENGLONES.find(({ motivo }) => motivo === "temporal")?.codigos);
  for (const red of REDES) {
    for (const [codigo, subcodigo] of RESPUESTAS) {
      const r = await rechazado(red, 500, codigo, subcodigo);
      assert.deepEqual([r.sinConfirmar, r.llamadas, r.rechazos], [pasajeros.has(codigo), 1, 0], `${red} ${codigo}/${subcodigo ?? ""}`);
    }
  }
});

/** Las partes que hacen una cosa u otra según el error de Meta. */
const PARTES = [
  "lib/redes/graph.ts", "lib/redes/presentacion.ts", "lib/redes/meta-canje.ts", "lib/redes/nombres.ts", "lib/redes/prender-avisos.ts",
  "lib/redes/revisar-las-del-equipo.ts", "lib/whatsapp/graph.ts", "lib/whatsapp/presentacion.ts",
  "app/(marketplace)/chat/redes/actions.ts", "app/(marketplace)/chat/whatsapp/actions.ts",
];
const TRATA_CON_META = /lib\/(?:redes|whatsapp)\//;
/** `codigo`, `error?.code`, `r.subcodigo`, `p_error_codigo`, `String(error.code)`… pero no `codigo.length`. */
const NOMBRA_UN_CODIGO = /(?:^|[.(\s])(?:(?:p_|error_|sub)*cod(?:e|igo)\w*|deMeta)!?\)?$/i;
const COMPARA: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.LessThanToken, ts.SyntaxKind.LessThanEqualsToken, ts.SyntaxKind.GreaterThanToken, ts.SyntaxKind.GreaterThanEqualsToken,
]);
/** `codigo < 0` solo pregunta si es de los propios. */
const DE_QUE_SIGNO: ReadonlySet<ts.SyntaxKind> = new Set([ts.SyntaxKind.LessThanToken, ts.SyntaxKind.GreaterThanEqualsToken]);

const nombraUnCodigo = (nodo: ts.Node): boolean => NOMBRA_UN_CODIGO.test(nodo.getText());
const estaEnLaLista = (nodo: ts.Node): boolean => (ts.isNumericLiteral(nodo) || ts.isStringLiteralLike(nodo)) && /^\d+$/.test(nodo.text) && DE_LA_LISTA.includes(Number(nodo.text));

/** La lista completa: `[1, 2] as const`, `new Set([1, 2])`, `new Map([[1, "a"]])`. */
const listaEntera = (nodo: ts.Node): ts.Node =>
  [ts.isArrayLiteralExpression, ts.isNewExpression, ts.isAsExpression, ts.isSatisfiesExpression].some((es) => es(nodo.parent)) ? listaEntera(nodo.parent) : nodo;

/** Si ese número se usa como el de un error. `comparados`: con qué se compara un código en ese archivo, o en qué lista se busca. */
function esComoCodigo(nodo: ts.NumericLiteral | ts.StringLiteralLike, comparados: ReadonlySet<string>): boolean {
  const { parent: padre } = nodo;
  const enLaLista = estaEnLaLista(nodo);
  // Los errores de la base también son números, pero van como texto.
  if (!ts.isNumericLiteral(nodo) && !enLaLista) return false;
  if (ts.isBinaryExpression(padre) && COMPARA.has(padre.operatorToken.kind)) {
    if (nodo.text === "0" && DE_QUE_SIGNO.has(padre.operatorToken.kind)) return false;
    return nombraUnCodigo(padre.left === nodo ? padre.right : padre.left);
  }
  if (ts.isCaseClause(padre)) return nombraUnCodigo(padre.parent.parent.expression);
  if (ts.isVariableDeclaration(padre)) return comparados.has(padre.name.getText());
  if (ts.isPropertyAssignment(padre)) return padre.name === nodo ? enLaLista : nombraUnCodigo(padre.name);
  if (!ts.isArrayLiteralExpression(padre) || !enLaLista) return false;
  // Una lista con alguno que no sea de contar: `new Set([4, 551])`, `[[190, "llave"]]`.
  if (padre.elements.some((este) => estaEnLaLista(este) && Number((este as ts.NumericLiteral).text) >= 10)) return true;
  // O una donde se busca un código: `[1, 2].includes(codigo)`, `new Set([1, 2]).has(codigo)`, o esa con su nombre.
  const { parent: donde } = listaEntera(padre);
  if (ts.isVariableDeclaration(donde)) return comparados.has(donde.name.getText());
  return ts.isPropertyAccessExpression(donde) && ts.isCallExpression(donde.parent) && donde.parent.arguments.some(nombraUnCodigo);
}

/**
 * Los números de error de Meta escritos en un archivo. Uno de cinco cifras no se confunde con nada, y si el
 * archivo trata con Meta tampoco uno de tres, menos el 100. Los demás cuentan si ahí se usan como código.
 */
function numerosSueltos(ruta: string, fuente: string): string[] {
  const trata = TRATA_CON_META.test(ruta) || TRATA_CON_META.test(fuente);
  if (!trata && !/\d{5}/.test(fuente.replaceAll("_", ""))) return [];
  const arbol = ts.createSourceFile(ruta, fuente, ts.ScriptTarget.Latest, true, ruta.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const nodos: ts.Node[] = [arbol];
  for (const nodo of nodos) ts.forEachChild(nodo, (hijo) => { nodos.push(hijo); });
  const comparados = new Set(nodos.flatMap((nodo) => {
    if (ts.isCallExpression(nodo) && ts.isPropertyAccessExpression(nodo.expression) && nodo.arguments.some(nombraUnCodigo)) return [nodo.expression.expression.getText()];
    if (!ts.isBinaryExpression(nodo) || !COMPARA.has(nodo.operatorToken.kind)) return [];
    return [[nodo.left, nodo.right], [nodo.right, nodo.left]].flatMap(([uno, otro]) => (uno && otro && nombraUnCodigo(uno) ? [otro.getText()] : []));
  }));
  return nodos.flatMap((nodo) => {
    if (!(ts.isNumericLiteral(nodo) || ts.isStringLiteralLike(nodo)) || !/^\d+$/.test(nodo.text)) return [];
    const { length: cifras } = nodo.text;
    const inconfundible = estaEnLaLista(nodo) && (cifras >= 5 || (trata && cifras === 3 && nodo.text !== "100"));
    if (!inconfundible && !(trata && esComoCodigo(nodo, comparados))) return [];
    return [`${ruta}:${arbol.getLineAndCharacterOfPosition(nodo.getStart()).line + 1} ${nodo.text}`];
  });
}

test("nadie más escribe un número de error de Meta: cada parte le pregunta a la lista", () => {
  const leer = (ruta: string) => readFileSync(path.join(WEB, ruta), "utf8");
  const sueltos = ["app", "components", "hooks", "lib"]
    .flatMap((carpeta) => readdirSync(path.join(WEB, carpeta), { recursive: true, encoding: "utf8" }).map((ruta) => `${carpeta}/${ruta.replaceAll("\\", "/")}`))
    .filter((ruta) => /(?<!\.test)\.tsx?$/.test(ruta) && !ruta.startsWith("lib/pruebas/") && ruta !== "lib/redes/clasificar.ts")
    .flatMap((ruta) => numerosSueltos(ruta, leer(ruta)));
  assert.deepEqual(sueltos, [], "ponlo en lib/redes/clasificar.ts");
  for (const parte of PARTES) assert.match(leer(parte), /from "(?:\.|@\/lib\/redes)\/clasificar"/, parte);
});

test("la guardia distingue un número de Meta de los demás", () => {
  const casos: Array<[codigo: string, numeros: string[]]> = [
    ["if (error?.code === 190) tirar();", ["190"]],
    ["const fueraDePlazo = 131_047 === r.codigo;", ["131047"]],
    ["if (codigo >= 200 && codigo <= 299) avisar();", ["200", "299"]],
    ["if (codigo === 0) tirar();", ["0"]],
    ["switch (envio.codigo) { case 10: break; case 2534022: break; }", ["10", "2534022"]],
    ["const ESPERADOS = new Set([4, 551]);", ["4", "551"]],
    ["const DE_UN_PERMISO = [3, 10] as const;", ["3", "10"]],
    ['const MOTIVOS = new Map([[190, "llave"], [131030, "prueba"]]);', ["190", "131030"]],
    ["if ([1, 2].includes(subcodigo)) otraVez();", ["1", "2"]],
    ["if (new Set([1, 2, 4]).has(perfil.codigo)) return;", ["1", "2", "4"]],
    ["const PASAJEROS = [1, 2] as const; const otraVez = PASAJEROS.includes(r.codigo);", ["1", "2"]],
    ['const MOTIVOS = new Map([[0, "llave"], [3, "permiso"]]); const motivo = MOTIVOS.get(codigo);', ["0", "3"]],
    ["return { ok: false, codigo: 10 };", ["10"]],
    ['const TEXTOS = { 190: "Vuelve a conectar" };', ["190"]],
    ["const RECHAZADA = 190; const tirar = codigo === RECHAZADA;", ["190"]],
    ["const SIN_PERMISO = 10; const pedirlo = codigo === SIN_PERMISO;", ["10"]],
    // Aunque no se vea que es un código.
    ["const { code: numero } = error; if (numero === 190) tirar();", ["190"]],
    ["export const DE_LA_LLAVE = 190 as const;", ["190"]],
    ['if (String(error.code) === "190") tirar();', ["190"]],
    // Uno que tampoco está en la lista se escribe en ella.
    ["if (r.codigo === 999999) avisar();", ["999999"]],
    ["if (codigo < 0 || codigo === -3) return;", []],
    ['if (error.code === "42501") return;', []],
    ['const PROPIOS = new Set(["22023", "55000"]);', []],
    ["if (r.status === 200 || r.status >= 500) return responder(200, { codigo });", []],
    ["const MAXIMO = 100; if (codigo.length > 100) codigo.slice(0, 10);", []],
    ["[1, 2, 3].map(pintar);", []],
    ["const PASOS = new Set([1, 2, 3]); if (PASOS.has(paso)) pintar(codigo);", []],
    ["setTimeout(pintar, 100); setTimeout(pintar, 1200);", []],
  ];
  for (const [codigo, numeros] of casos) assert.deepEqual(numerosSueltos("lib/redes/x.ts", codigo).map((suelto) => suelto.split(" ")[1]), numeros, codigo);
  // Donde no se trata con Meta, el 1 puede ser que no hay permiso para la ubicación, y 190 una medida. Uno largo, no.
  assert.deepEqual(numerosSueltos("lib/mapa.ts", "if (error.code === 1) return;\nconst ancho = 190;\nconst otro = 131047;"), ["lib/mapa.ts:3 131047"]);
});

test("la guía para quien atiende un problema trae los mismos números que la lista", () => {
  const guia = readFileSync(path.join(WEB, "../../docs/BANDEJA-INSTAGRAM-MESSENGER-2026-12-22.md"), "utf8");
  const seccion = guia.split(/^## /m).find((parte) => parte.startsWith("Qué quiere decir el número de un error de Meta")) ?? "";
  const enLaGuia = seccion.split("\n").filter((linea) => linea.startsWith("|")).flatMap((linea) => linea.split("|")[1]?.match(/\d+/g) ?? []).map(Number);
  const ordenados = (numeros: readonly number[]) => [...new Set(numeros)].sort((a, b) => a - b);
  assert.deepEqual(ordenados(enLaGuia), ordenados([...DE_LA_LISTA, 200, 299]));
  // Quien busca por qué se tiró una llave no siempre va a encontrar un 190.
  assert.match(seccion.replace(/\s+/g, " "), /También se tira sin un 190\*\*: .*\(-6\).*WhatsApp Business.*el permiso en Meta/);
});
