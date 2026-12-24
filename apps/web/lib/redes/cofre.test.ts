import assert from "node:assert/strict";
import { Console } from "node:console";
import * as crypto from "node:crypto";
import { Writable } from "node:stream";
import test from "node:test";
import { format, inspect } from "node:util";
import * as Sentry from "@sentry/nextjs";
import { cargarReal } from "../pruebas/cargar-real";
import type { LugarDeLlave } from "./cofre";

type Cofre = typeof import("./cofre");
type Entorno = Record<string, string | undefined>;

/** Las expresiones con las que la base acepta un texto cifrado y una huella. */
const CIFRADA_DE_LA_BASE = /^v1\.[0-9]{1,4}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]+$/;
const HUELLA_DE_LA_BASE = /^[0-9a-f]{64}$/;

const BASE64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const LUGAR: LugarDeLlave = { fila: "fila-1", tienda: "tienda-ana", red: "instagram" };

const cargar = (stubs: Record<string, object> = {}) => cargarReal<Cofre>("lib/redes/cofre.ts", { stubs });

// Los valores se arman en ejecucion: asi no hay ninguno escrito que el escaneo de
// secretos marque, ni que Sentry se lleve con las lineas de codigo de esta prueba.
const nuevaClave = () => crypto.randomBytes(32).toString("base64");
const nuevoValor = () => `EAAfalsa${crypto.randomBytes(24).toString("hex")}`;

const entorno = (activa: string, claves: Record<number, string>): Entorno => ({
  REDES_LLAVE_MAESTRA_ACTIVA: activa,
  ...Object.fromEntries(Object.entries(claves).map(([numero, clave]) => [`REDES_LLAVE_MAESTRA_${numero}`, clave])),
});

/** Cambia una de las cinco partes: version, numero, nonce, sello y texto. */
const conParte = (cifrada: string, cual: number, parte: string) => cifrada.split(".").with(cual, parte).join(".");

/** El formato hecho a mano, sin el modulo. */
function cifrarAMano(valor: string, clave: string, datosLigados: string[], nonce = crypto.randomBytes(12)): string {
  const cifrador = crypto.createCipheriv("aes-256-gcm", Buffer.from(clave, "base64"), nonce);
  cifrador.setAAD(Buffer.from(JSON.stringify(datosLigados)));
  const texto = Buffer.concat([cifrador.update(valor, "utf8"), cifrador.final()]);
  return ["v1", "1", ...[nonce, cifrador.getAuthTag(), texto].map((bytes) => bytes.toString("base64url"))].join(".");
}

function errorDe(hacer: () => unknown): Error {
  try {
    hacer();
  } catch (error) {
    assert.ok(error instanceof Error);
    return error;
  }
  return assert.fail("no fallo");
}

function noAbre(c: Cofre, cifrada: string, lugar: LugarDeLlave, env: Entorno, caso: string): Error {
  const error = errorDe(() => c.abrirLlave(cifrada, lugar, env));
  assert.ok(error instanceof c.LlaveQueNoAbre, `${caso}: ${error.name}: ${error.message}`);
  return error;
}

/** Lo que un registro sacaria de un error. */
const comoSale = (error: Error) =>
  [String(error), error.stack, inspect(error, { showHidden: true, depth: null }), JSON.stringify(error, Object.getOwnPropertyNames(error))].join("\n");

/** Ni entero ni en pedazos: node:crypto corta los valores que cita en sus errores. */
function sinRastro(texto: string, secretos: string[], caso: string): void {
  for (const secreto of secretos) {
    for (let i = 0; i + 10 <= secreto.length; i++) {
      assert.ok(!texto.includes(secreto.slice(i, i + 10)), `${caso}: se ve un secreto`);
    }
  }
}

test("una llave dice [llave] donde se imprima o se copie, y solo revelar() da su valor", async () => {
  const c = await cargar();
  const valor = nuevoValor();
  const llave = new c.Llave(valor);
  assert.equal(llave.revelar(), valor);

  assert.equal(String(llave), "[llave]");
  assert.equal(`Bearer ${llave}`, "Bearer [llave]");
  // El signo + no llama primero a toString(): mandarian un valueOf() o un Symbol.toPrimitive.
  assert.equal("Bearer " + llave, "Bearer [llave]");
  assert.equal(llave + "", "[llave]");
  assert.equal(JSON.stringify({ llave }), '{"llave":"[llave]"}');
  assert.equal(inspect({ llave }), "{ llave: [llave] }");
  assert.equal(format("%s %o %O %j", llave, llave, llave, llave), '[llave] [llave] [llave] "[llave]"');

  const casos: Array<[string, string]> = [
    // Las cuatro primeras no llaman a los metodos del objeto: copian o enseñan lo que lleva puesto.
    ["structuredClone", inspect(structuredClone(llave))],
    ["una copia con ...", inspect({ ...llave })],
    ["console.dir", inspect(llave, { customInspect: false, showHidden: true, depth: null })],
    ["sus propiedades", inspect(Object.getOwnPropertyDescriptors(llave))],
    ["el mensaje de un error", comoSale(new Error(`fallo con ${llave}`))],
    ["la causa de un error", comoSale(new Error("fallo", { cause: llave }))],
    ["un dato de un error", comoSale(Object.assign(new Error("fallo"), { llave }))],
  ];
  for (const [caso, sale] of casos) {
    assert.ok(sale.includes("[llave]"), `${caso}: ${sale}`);
    sinRastro(sale, [valor], caso);
  }
});

test("una llave vacia no es una llave: falla al crearla, no al guardarla", async () => {
  const c = await cargar();
  assert.throws(() => new c.Llave(""), { name: "TypeError", message: "La llave viene vacía." });
  // Lo que queda si Meta contesta sin el campo, o con algo que no es texto.
  for (const valor of [undefined, 123]) {
    assert.throws(() => new c.Llave(valor as never), { name: "TypeError", message: "La llave viene vacía." });
  }
});

test("ida y vuelta, con la forma que pide la base: con acentos, de 1 a 60 letras y de 4 KB", async () => {
  const c = await cargar();
  const env = entorno("1", { 1: nuevaClave() });
  const largos = Array.from({ length: 60 }, (_, i) => "k".repeat(i + 1));
  for (const valor of [nuevoValor(), "ñandú, corazón, 漢字 y \u{1F511}", ...largos, "k".repeat(4096)]) {
    const cifrada = c.cifrarLlave(new c.Llave(valor), LUGAR, env);
    assert.match(cifrada, CIFRADA_DE_LA_BASE);
    assert.equal(c.abrirLlave(cifrada, LUGAR, env).revelar(), valor);
  }
});

test("dos cifrados del mismo valor no se parecen", async () => {
  const c = await cargar();
  const env = entorno("1", { 1: nuevaClave() });
  const llave = new c.Llave(nuevoValor());
  const partes = Array.from({ length: 200 }, () => c.cifrarLlave(llave, LUGAR, env).split(".").slice(2));
  for (const cual of [0, 1, 2]) assert.equal(new Set(partes.map((parte) => parte[cual])).size, 200, `parte ${cual}`);
});

test("el nonce de cada cifrado son 12 bytes que node:crypto acaba de dar, y el pase, 32", async () => {
  // Repetir un nonce con la misma clave rompe el cifrado. Un contador, que vuelve a empezar en
  // cada arranque, o un nonce con pocos bytes al azar pasarian la prueba de arriba.
  const dados: Array<[number, string]> = [];
  const randomBytes = (cuantos: number) => {
    const bytes = crypto.randomBytes(cuantos);
    // Se apuntan en texto y ya: si despues alguien los retoca, no coinciden.
    dados.push([cuantos, bytes.toString("base64url")]);
    return bytes;
  };
  const c = await cargar({ "node:crypto": { ...crypto, randomBytes } });
  const env = entorno("1", { 1: nuevaClave() });
  const llave = new c.Llave(nuevoValor());
  const primera = c.cifrarLlave(llave, LUGAR, env);
  const cifradas = [primera, c.cifrarLlave(llave, LUGAR, env), c.recifrarLlave(primera, LUGAR, env)];
  const pase = c.generarPase();
  assert.deepEqual(dados, [...cifradas.map((cifrada) => [12, cifrada.split(".")[2]]), [32, pase]]);
});

test("el formato no cambia: si esto deja de abrir, lo que ya esta guardado tampoco abre", async () => {
  const c = await cargar();
  const clave = nuevaClave();
  const env = entorno("1", { 1: clave });
  const valor = nuevoValor();
  const { fila, tienda, red } = LUGAR;
  assert.equal(c.abrirLlave(cifrarAMano(valor, clave, ["v1", "1", fila, tienda, red]), LUGAR, env).revelar(), valor);

  noAbre(c, cifrarAMano(valor, clave, ["1", fila, tienda, red]), LUGAR, env, "sin la version en lo ligado");
  noAbre(c, cifrarAMano(valor, clave, ["v1", "1", fila, tienda, red], crypto.randomBytes(16)), LUGAR, env, "con un nonce de 16 bytes");
  // Ni aunque exista la variable con ese numero.
  for (const numero of ["01", "10000"]) {
    const conNumero = conParte(cifrarAMano(valor, clave, ["v1", numero, fila, tienda, red]), 1, numero);
    noAbre(c, conNumero, LUGAR, { ...env, [`REDES_LLAVE_MAESTRA_${numero}`]: clave }, `con el numero ${numero}`);
  }
});

test("cambiar un solo caracter, en cualquier parte y por cualquier otro: no abre", async () => {
  const c = await cargar();
  const env = entorno("1", { 1: nuevaClave() });
  // Segun el largo, al ultimo caracter de base64url le sobran 4 bits, 2 o ninguno.
  for (const valor of ["k".repeat(10), "k".repeat(11), "k".repeat(12)]) {
    const cifrada = c.cifrarLlave(new c.Llave(valor), LUGAR, env);
    for (let i = 0; i < cifrada.length; i++) {
      for (const otro of BASE64URL) {
        if (otro !== cifrada[i]) noAbre(c, cifrada.slice(0, i) + otro + cifrada.slice(i + 1), LUGAR, env, `posicion ${i}, ${otro}`);
      }
    }
  }
});

test("un sello recortado no abre: lo para la medida propia y, aparte, la que se le da a node:crypto", async () => {
  const opciones: unknown[] = [];
  // Sin decirle cuanto mide el sello, node:crypto acepta uno de 4 bytes.
  const createDecipheriv = (algoritmo: "aes-256-gcm", clave: Buffer, nonce: Buffer, opcion?: crypto.CipherGCMOptions) => {
    opciones.push(opcion);
    return crypto.createDecipheriv(algoritmo, clave, nonce);
  };
  const c = await cargar({ "node:crypto": { ...crypto, createDecipheriv } });
  const env = entorno("1", { 1: nuevaClave() });
  const valor = nuevoValor();
  const cifrada = c.cifrarLlave(new c.Llave(valor), LUGAR, env);
  const sello = Buffer.from(cifrada.split(".")[3] ?? "", "base64url");
  assert.equal(sello.length, 16);
  for (const bytes of [0, 4, 8, 12, 13, 14, 15]) {
    noAbre(c, conParte(cifrada, 3, sello.subarray(0, bytes).toString("base64url")), LUGAR, env, `sello de ${bytes} bytes`);
  }
  assert.equal(c.abrirLlave(cifrada, LUGAR, env).revelar(), valor);
  assert.deepEqual(opciones, [{ authTagLength: 16 }]);
});

test("en otra fila, otra tienda u otra red no abre, ni con otro numero de clave", async () => {
  const c = await cargar();
  const clave = nuevaClave();
  // La misma clave con tres numeros: lo unico que los distingue es lo ligado.
  const env = entorno("1", { 1: clave, 2: clave, 11: clave });
  const llave = new c.Llave(nuevoValor());
  const cifrada = c.cifrarLlave(llave, LUGAR, env);
  noAbre(c, cifrada, { ...LUGAR, fila: "fila-2" }, env, "otra fila");
  noAbre(c, cifrada, { ...LUGAR, tienda: "tienda-beto" }, env, "otra tienda");
  noAbre(c, cifrada, { ...LUGAR, red: "messenger" }, env, "otra red");
  noAbre(c, conParte(cifrada, 1, "2"), LUGAR, env, "otro numero");

  // Pasar letras de un dato al de al lado tampoco abre, lleven lo que lleven.
  const juntos = ["", "|", ".", ":", ",", '","', "\\", "\0", "\n"].map((en): [LugarDeLlave, LugarDeLlave] => [
    { ...LUGAR, fila: `a${en}b`, tienda: "c" },
    { ...LUGAR, fila: "a", tienda: `b${en}c` },
  ]);
  for (const [uno, otro] of juntos) {
    const deUno = c.cifrarLlave(llave, uno, env);
    assert.equal(c.abrirLlave(deUno, uno, env).revelar(), llave.revelar());
    noAbre(c, deUno, otro, env, inspect([uno, otro]));
  }
  const conLa1 = c.cifrarLlave(llave, { ...LUGAR, fila: "1x" }, env);
  noAbre(c, conParte(conLa1, 1, "11"), { ...LUGAR, fila: "x" }, env, "del numero a la fila");
});

test("sin una fila, una tienda y una red de verdad ni se cifra ni se abre, y al abrir no parece culpa de la llave", async () => {
  const c = await cargar();
  const env = entorno("1", { 1: nuevaClave() });
  const llave = new c.Llave(nuevoValor());
  const cifrada = c.cifrarLlave(llave, LUGAR, env);
  // Los que no son texto se escribirian igual en lo ligado: dos simbolos distintos, por ejemplo.
  const descuidos = [{ fila: "" }, { tienda: "" }, { tienda: undefined }, { red: "" }, { red: "tiktok" }, { fila: Symbol("fila") }, { tienda: {} }];
  for (const descuido of descuidos) {
    const lugar = { ...LUGAR, ...descuido } as LugarDeLlave;
    for (const hacer of [() => c.cifrarLlave(llave, lugar, env), () => c.abrirLlave(cifrada, lugar, env), () => c.recifrarLlave(cifrada, lugar, env)]) {
      const error = errorDe(hacer);
      const esperado = ["TypeError", "Falta la fila, la tienda o la red de la llave, o alguna no es válida."];
      assert.deepEqual([error.name, error.message], esperado, inspect(descuido));
    }
  }
});

test("de la clave 1 a la 2 no se pierde ninguna llave, y ya sin la 1 solo abre lo de la 2", async () => {
  const c = await cargar();
  const claves = { 1: nuevaClave(), 2: nuevaClave() };
  const antes = entorno("1", { 1: claves[1] });
  const guardadas = ["ana", "beto", "carla"].map((tienda) => {
    const lugar = { ...LUGAR, fila: `fila-de-${tienda}`, tienda };
    const valor = nuevoValor();
    return { lugar, valor, cifrada: c.cifrarLlave(new c.Llave(valor), lugar, antes) };
  });
  for (const { cifrada } of guardadas) assert.equal(c.usaLaClaveActiva(cifrada, antes), true);

  const durante = entorno("2", claves);
  assert.match(c.cifrarLlave(new c.Llave(nuevoValor()), LUGAR, durante), /^v1\.2\./);
  const recifradas = guardadas.map(({ lugar, valor, cifrada }) => {
    assert.equal(c.abrirLlave(cifrada, lugar, durante).revelar(), valor);
    assert.equal(c.usaLaClaveActiva(cifrada, durante), false);
    const nueva = c.recifrarLlave(cifrada, lugar, durante);
    assert.equal(c.usaLaClaveActiva(nueva, durante), true);
    return { lugar, valor, cifrada: nueva };
  });

  const despues = entorno("2", { 2: claves[2] });
  for (const { lugar, valor, cifrada } of recifradas) assert.equal(c.abrirLlave(cifrada, lugar, despues).revelar(), valor);
  for (const { lugar, cifrada } of guardadas) {
    noAbre(c, cifrada, lugar, despues, "abrir lo de la 1");
    assert.throws(() => c.recifrarLlave(cifrada, lugar, despues), c.LlaveQueNoAbre);
  }
  assert.equal(c.usaLaClaveActiva("esto no es un texto cifrado", despues), false);
});

test("una llave buena tampoco abre donde falta su clave maestra: tieneSuClave lo dice, para no tirarla", async () => {
  const c = await cargar();
  const claves = { 1: nuevaClave(), 2: nuevaClave() };
  const valor = nuevoValor();
  const nuevo = entorno("2", claves);
  const cifrada = c.cifrarLlave(new c.Llave(valor), LUGAR, nuevo);

  // Al cambiar de clave, el despliegue anterior sigue vivo un rato y no tiene la 2.
  const anterior = entorno("1", { 1: claves[1] });
  noAbre(c, cifrada, LUGAR, anterior, "donde falta su clave");
  assert.equal(c.tieneSuClave(cifrada, anterior), false);
  // Por eso la 2 se despliega antes de activarla: con ella puesta, el anterior ya abre.
  const preparado = entorno("1", claves);
  assert.equal(c.abrirLlave(cifrada, LUGAR, preparado).revelar(), valor);
  assert.equal(c.tieneSuClave(cifrada, preparado), true);

  // Con su clave puesta, lo que no abre es que esta mal.
  noAbre(c, cifrada, { ...LUGAR, tienda: "tienda-beto" }, nuevo, "copiada a otra tienda");
  assert.equal(c.tieneSuClave(cifrada, nuevo), true);

  for (const rota of ["esto no es un texto cifrado", null as never]) assert.equal(c.tieneSuClave(rota, nuevo), false);
  assert.throws(() => c.tieneSuClave(cifrada, entorno("1", { 2: `${claves[2]}x` })), c.CofreSinConfigurar);
});

test("la misma clave pegada con dos numeros no cambia nada: recifrar lo dice", async () => {
  const c = await cargar();
  const clave = nuevaClave();
  const cifrada = c.cifrarLlave(new c.Llave(nuevoValor()), LUGAR, entorno("1", { 1: clave }));
  const error = errorDe(() => c.recifrarLlave(cifrada, LUGAR, entorno("2", { 1: clave, 2: `${clave}\n` })));
  assert.deepEqual([error.name, error.message], ["CofreSinConfigurar", "REDES_LLAVE_MAESTRA_2 es la misma clave que REDES_LLAVE_MAESTRA_1."]);
  sinRastro(comoSale(error), [clave, cifrada], "la misma clave");
  // Lo que ya esta con la activa si se puede volver a cifrar.
  assert.match(c.recifrarLlave(cifrada, LUGAR, entorno("1", { 1: clave })), /^v1\.1\./);
});

test("una clave maestra que falta o esta mal pegada: el error nombra la variable y nunca su valor", async () => {
  const c = await cargar();
  const buena = nuevaClave();
  const de = (bytes: number) => crypto.randomBytes(bytes).toString("base64");
  // Empieza por +/ en base64 y por -_ en base64url.
  const conSignos = Buffer.concat([Buffer.from([0xfb, 0xff]), crypto.randomBytes(30)]);
  const noEsNumero = "REDES_LLAVE_MAESTRA_ACTIVA no es un número de una a cuatro cifras sin ceros delante.";
  const casos: Array<[Entorno, string]> = [
    [{}, "Falta REDES_LLAVE_MAESTRA_ACTIVA."],
    [entorno(" \n", { 1: buena }), "Falta REDES_LLAVE_MAESTRA_ACTIVA."],
    [entorno("uno", { 1: buena }), noEsNumero],
    [entorno("10000", { 10000: buena }), noEsNumero],
    [{ REDES_LLAVE_MAESTRA_ACTIVA: "01", REDES_LLAVE_MAESTRA_01: buena, REDES_LLAVE_MAESTRA_1: buena }, noEsNumero],
    // La clave pegada en el renglon de al lado.
    [entorno(buena, { 1: "1" }), noEsNumero],
    [entorno("2", { 1: buena }), "Falta REDES_LLAVE_MAESTRA_2."],
    [entorno("1", { 1: " \r\n" }), "Falta REDES_LLAVE_MAESTRA_1."],
    [entorno("1", { 1: `"${buena}"` }), "REDES_LLAVE_MAESTRA_1 no es base64."],
    [entorno("1", { 1: `${buena.slice(0, 20)} ${buena.slice(20)}` }), "REDES_LLAVE_MAESTRA_1 no es base64."],
    [entorno("1", { 1: buena.slice(0, 41) }), "REDES_LLAVE_MAESTRA_1 no es base64."],
    // Sin el = del final, y en base64url.
    [entorno("1", { 1: buena.slice(0, -1) }), "REDES_LLAVE_MAESTRA_1 no es base64."],
    [entorno("1", { 1: conSignos.toString("base64url") }), "REDES_LLAVE_MAESTRA_1 no es base64."],
    [entorno("1", { 1: de(16) }), "REDES_LLAVE_MAESTRA_1 no mide 32 bytes."],
    [entorno("1", { 1: de(31) }), "REDES_LLAVE_MAESTRA_1 no mide 32 bytes."],
    [entorno("1", { 1: de(33) }), "REDES_LLAVE_MAESTRA_1 no mide 32 bytes."],
    [entorno("1", { 1: crypto.randomBytes(32).toString("hex") }), "REDES_LLAVE_MAESTRA_1 no mide 32 bytes."],
    // Lo que se pone de relleno mientras llega la de verdad.
    [entorno("1", { 1: Buffer.alloc(32).toString("base64") }), "REDES_LLAVE_MAESTRA_1 tiene todos sus bytes iguales."],
    [entorno("1", { 1: Buffer.alloc(32, "a").toString("base64") }), "REDES_LLAVE_MAESTRA_1 tiene todos sus bytes iguales."],
  ];
  const valor = nuevoValor();
  for (const [env, mensaje] of casos) {
    const error = errorDe(() => c.cifrarLlave(new c.Llave(valor), LUGAR, env));
    assert.ok(error instanceof c.CofreSinConfigurar, mensaje);
    assert.deepEqual([error.name, error.message], ["CofreSinConfigurar", mensaje]);
    const pegadas = Object.values(env).flatMap((pegada) => pegada?.trim() ?? []);
    sinRastro(comoSale(error), [valor, ...pegadas], mensaje);
  }
});

test("en la clave y en su numero se toleran los espacios y el salto de linea que deja el pegado", async () => {
  const c = await cargar();
  const clave = nuevaClave();
  const valor = nuevoValor();
  const cifrada = c.cifrarLlave(new c.Llave(valor), LUGAR, entorno(" 1 \n", { 1: `${clave} \r\n` }));
  assert.equal(c.abrirLlave(cifrada, LUGAR, entorno("1", { 1: clave })).revelar(), valor);
  assert.equal(c.usaLaClaveActiva(cifrada, entorno("1\n", { 1: clave })), true);
});

test("las claves maestras se leen al usarlas, no al importar", async (t) => {
  const c = await cargar();
  const valor = nuevoValor();
  const puestas = entorno("1", { 1: nuevaClave(), 2: nuevaClave() });
  const habia = Object.keys(puestas).map((nombre) => [nombre, process.env[nombre]] as const);
  t.after(() => {
    for (const [nombre, antes] of habia) {
      if (antes === undefined) delete process.env[nombre];
      else process.env[nombre] = antes;
    }
  });
  Object.assign(process.env, puestas);
  const conLa1 = c.cifrarLlave(new c.Llave(valor), LUGAR);
  assert.equal(c.abrirLlave(conLa1, LUGAR).revelar(), valor);
  assert.equal(c.usaLaClaveActiva(conLa1), true);
  assert.equal(c.tieneSuClave(conLa1), true);
  process.env.REDES_LLAVE_MAESTRA_ACTIVA = "2";
  assert.equal(c.usaLaClaveActiva(conLa1), false);
  const conLa2 = c.recifrarLlave(conLa1, LUGAR);
  assert.match(conLa2, /^v1\.2\./);
  assert.equal(c.abrirLlave(conLa2, LUGAR).revelar(), valor);
});

test("todo lo que no abre da el mismo error, sin pistas y sin el texto", async () => {
  const c = await cargar();
  const maestra = nuevaClave();
  const env = entorno("1", { 1: maestra, 2: nuevaClave() });
  const valor = nuevoValor();
  const cifrada = c.cifrarLlave(new c.Llave(valor), LUGAR, env);
  const [, , nonce = "", sello = "", texto = ""] = cifrada.split(".");
  const casos: Array<[string, string, LugarDeLlave?, Entorno?]> = [
    ["de una clave que no existe", conParte(cifrada, 1, "7")],
    ["con otra clave maestra", cifrada, LUGAR, entorno("1", { 1: nuevaClave() })],
    ["copiada a otra tienda", cifrada, { ...LUGAR, tienda: "tienda-beto" }],
    ["alterada", conParte(cifrada, 4, `${texto.startsWith("A") ? "B" : "A"}${texto.slice(1)}`)],
    ["de otra version", conParte(cifrada, 0, "v2")],
    ["con la V mayuscula", conParte(cifrada, 0, "V1")],
    ["sin numero", conParte(cifrada, 1, "")],
    ["con el nombre de otra variable por numero", conParte(cifrada, 1, "ACTIVA")],
    ["con ceros de mas", conParte(cifrada, 1, "01")],
    ["sin texto", conParte(cifrada, 4, "")],
    ["con una parte de menos", `v1.1.${nonce}.${sello}`],
    ["con una parte de mas", `${cifrada}.${texto}`],
    ["con relleno", `${cifrada}=`],
    ["con basura que base64url ignora", conParte(cifrada, 3, `${sello.slice(0, 5)}!${sello.slice(5)}`)],
    ["con un salto de linea", `${cifrada}\n`],
    ["con un espacio delante", ` ${cifrada}`],
    ["sin cifrar", valor],
    ["vacia", ""],
    ["la de una llave ya retirada", null as never],
  ];
  const vistos = casos.map(([caso, guardada, lugar = LUGAR, entornoDelCaso = env]) => {
    const error = noAbre(c, guardada, lugar, entornoDelCaso, caso);
    sinRastro(comoSale(error), [valor, maestra, cifrada], caso);
    const lanzadoEn = error.stack?.split("\n")[1];
    return { nombre: error.name, mensaje: error.message, propias: Object.getOwnPropertyNames(error), lanzadoEn };
  });
  assert.equal(vistos[0]?.nombre, "LlaveQueNoAbre");
  assert.equal(vistos[0]?.mensaje, "La llave guardada no abre.");
  for (const [i, visto] of vistos.entries()) assert.deepEqual(visto, vistos[0], casos[i]?.[0]);
});

test("al abrir, «falta configurar» se distingue de «no abre»", async () => {
  const c = await cargar();
  const buena = nuevaClave();
  const cifrada = c.cifrarLlave(new c.Llave(nuevoValor()), LUGAR, entorno("1", { 1: buena }));
  const sinConfigurar: Array<[Entorno, string]> = [
    // Un despliegue sin las variables: la llave guardada esta bien.
    [{}, "Falta REDES_LLAVE_MAESTRA_ACTIVA."],
    [{ REDES_LLAVE_MAESTRA_2: buena }, "Falta REDES_LLAVE_MAESTRA_ACTIVA."],
    [entorno("1", { 2: buena }), "Falta REDES_LLAVE_MAESTRA_1."],
    [entorno("1", { 1: buena.slice(4) }), "REDES_LLAVE_MAESTRA_1 no mide 32 bytes."],
    // Activa ya la 2, y la 1 se estropeo al volver a pegarla.
    [entorno("2", { 1: `${buena}x`, 2: nuevaClave() }), "REDES_LLAVE_MAESTRA_1 no es base64."],
  ];
  for (const [env, mensaje] of sinConfigurar) {
    for (const hacer of [c.abrirLlave, c.recifrarLlave]) {
      const error = errorDe(() => hacer(cifrada, LUGAR, env));
      assert.ok(error instanceof c.CofreSinConfigurar && !(error instanceof c.LlaveQueNoAbre), mensaje);
      assert.equal(error.message, mensaje);
      sinRastro(comoSale(error), [buena, cifrada], mensaje);
    }
  }
  assert.throws(() => c.usaLaClaveActiva(cifrada, {}), c.CofreSinConfigurar);

  // Si la suya esta bien puesta abre, aunque lo que falle sea la que cifra lo nuevo.
  for (const env of [entorno("2", { 1: buena }), { REDES_LLAVE_MAESTRA_1: buena }]) {
    assert.ok(c.abrirLlave(cifrada, LUGAR, env) instanceof c.Llave);
    assert.throws(() => c.recifrarLlave(cifrada, LUGAR, env), c.CofreSinConfigurar);
  }
});

test("un pase son 256 bits al azar, y su huella es su SHA-256", async () => {
  const c = await cargar();
  const pases = Array.from({ length: 200 }, () => c.generarPase());
  assert.equal(new Set(pases).size, 200);
  for (const pase of pases) {
    assert.match(pase, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(Buffer.from(pase, "base64url").length, 32);
    assert.match(c.huellaDePase(pase), HUELLA_DE_LA_BASE);
  }
  // Vectores conocidos: FIPS 180-2 y la cadena vacia.
  assert.equal(c.huellaDePase("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.equal(c.huellaDePase(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
});

test("un pase solo coincide con su huella, y se compara en tiempo constante", async () => {
  let comparaciones = 0;
  const timingSafeEqual = (uno: Buffer, otro: Buffer) => {
    comparaciones++;
    return crypto.timingSafeEqual(uno, otro);
  };
  const c = await cargar({ "node:crypto": { ...crypto, timingSafeEqual } });
  const pase = c.generarPase();
  const huella = c.huellaDePase(pase);
  assert.equal(c.paseCoincide(pase, huella), true);
  assert.equal(c.paseCoincide(c.generarPase(), huella), false);
  assert.equal(comparaciones, 2);
  for (const otra of ["", huella.slice(0, 63), `${huella}0`, `${huella}zz`, huella.toUpperCase(), pase, "ñ".repeat(32), "z".repeat(64)]) {
    assert.equal(c.paseCoincide(pase, otra), false, otra);
  }
  // Sin comprobante la base da null, sin pase llega undefined, y repetido en una direccion llega una lista.
  const faltan = [[pase, null], [undefined, huella], [null, null], ["", c.huellaDePase("")], [[pase], huella], [pase, 7]] as Array<[string, string]>;
  for (const [uno, otra] of faltan) assert.equal(c.paseCoincide(uno, otra), false, inspect([uno, otra]));
});

test("la prueba del App Secret es el HMAC-SHA256 de la llave, en hexadecimal", async () => {
  const c = await cargar();
  // Dos vectores conocidos, el 2 de la RFC 4231 y el de la pagina de HMAC de Wikipedia: la clave
  // del HMAC es el App Secret y el dato, la llave.
  const llave = new c.Llave("what do ya want for nothing?");
  const prueba = "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843";
  assert.equal(c.pruebaDelAppSecret(llave, "Jefe"), prueba);
  assert.equal(
    c.pruebaDelAppSecret(new c.Llave("The quick brown fox jumps over the lazy dog"), "key"),
    "f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8",
  );

  // Con lo que deja el pegado sale igual. Y vacio lo dice: tambien daria una prueba, que Meta rechazaria.
  assert.equal(c.pruebaDelAppSecret(llave, " Jefe \r\n"), prueba);
  for (const falta of [undefined, "", " \n"]) {
    const error = errorDe(() => c.pruebaDelAppSecret(llave, falta));
    assert.deepEqual([error.name, error.message], ["CofreSinConfigurar", "Falta el App Secret."], inspect(falta));
  }
});

test("fuera del servidor no carga", async () => {
  const delNavegador = Object.defineProperty({}, "falla", {
    enumerable: true,
    get: () => {
      throw new Error("solo servidor");
    },
  });
  await assert.rejects(cargar({ "server-only": delNavegador }), /solo servidor/);
});

/** Lo que el servidor le mandaria a Sentry con su configuracion de verdad; nada sale a la red. */
async function interceptarSentry(): Promise<unknown[]> {
  process.env.SENTRY_DSN = "https://sintetico@sintetico.invalid/1";
  await import("../../sentry.server.config");
  const transporte = Sentry.getClient()?.getTransport();
  assert.ok(transporte, "sin transporte que interceptar");
  const sobres: unknown[] = [];
  transporte.send = async (sobre) => {
    sobres.push(sobre);
    return { statusCode: 200 };
  };
  transporte.flush = async () => true;
  return sobres;
}

test("ni Sentry ni la consola reciben la llave, la clave maestra o el App Secret", async (t) => {
  // Antes de iniciar Sentry, que envuelve la consola: la miga la deja el SDK y no se imprime nada.
  t.mock.method(console, "warn", () => {});
  const sobres = await interceptarSentry();
  t.after(() => Sentry.close(2_000));
  const c = await cargar();
  const [valor, maestra, appSecret] = [nuevoValor(), nuevaClave(), nuevoValor()];
  const env = entorno("1", { 1: maestra });

  // Sale bien, y alguien deja la llave en la consola y en un aviso.
  const cifrada = c.cifrarLlave(new c.Llave(valor), LUGAR, env);
  const llave = c.abrirLlave(cifrada, LUGAR, env);
  const peticion = { llave, prueba: c.pruebaDelAppSecret(llave, appSecret) };
  console.warn("peticion", llave, peticion);
  // Meta la rechaza y el error viaja con la peticion. Luego, los dos errores del cofre.
  const rechazo = Object.assign(new Error(`Meta no acepto ${llave}`, { cause: llave }), { peticion });
  const errores = [
    rechazo,
    errorDe(() => c.abrirLlave(cifrada, { ...LUGAR, tienda: "tienda-beto" }, env)),
    errorDe(() => c.cifrarLlave(llave, LUGAR, entorno("1", { 1: `${maestra}x` }))),
  ];
  for (const error of errores) Sentry.captureException(error, { extra: { peticion }, contexts: { red: { llave } } });
  await Sentry.flush(3_000);

  const eventos = sobres.flatMap((sobre) => (sobre as [unknown, Array<[{ type: string }, Record<string, unknown>]>])[1]).filter(([{ type }]) => type === "event");
  assert.equal(eventos.length, errores.length);
  for (const [, { extra, contexts, breadcrumbs }] of eventos) {
    assert.equal((extra as { peticion: { llave: unknown } }).peticion.llave, "[llave]");
    assert.deepEqual((contexts as { red: unknown }).red, { llave: "[llave]" });
    assert.match(JSON.stringify(breadcrumbs), /"arguments":\["peticion","\[llave\]"/);
  }
  sinRastro(JSON.stringify(sobres), [valor, maestra, appSecret], "Sentry");

  let impreso = "";
  const salida = new Writable({
    write(trozo, _codificacion, listo) {
      impreso += String(trozo);
      listo();
    },
  });
  const consola = new Console(salida, salida);
  consola.log(llave);
  consola.dir(llave);
  consola.table([peticion]);
  for (const error of errores) consola.error("fallo", error, { peticion });
  assert.match(impreso, /^\[llave\]\n/);
  sinRastro(impreso, [valor, maestra, appSecret], "consola");
});

test("se puede cifrar solo si la clave activa esta puesta y sirve", async () => {
  const c = await cargar();
  assert.equal(c.sePuedeCifrar(entorno("1", { 1: nuevaClave() })), true);
  for (const env of [{}, entorno("1", {}), entorno("2", { 1: nuevaClave() }), entorno("1", { 1: "corta" }), entorno("uno", { 1: nuevaClave() })]) {
    assert.equal(c.sePuedeCifrar(env), false);
  }
});
