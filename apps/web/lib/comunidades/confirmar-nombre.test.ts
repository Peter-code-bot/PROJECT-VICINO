import assert from "node:assert/strict";
import test from "node:test";
import { loQueFalta, nombreConfirmado, nombreParaEscribir, normalizarNombreConfirmacion } from "./confirmar-nombre";

test("el nombre exacto confirma", () => {
  assert.equal(nombreConfirmado("Mercado San José", "Mercado San José"), true);
});

test("mayusculas, tildes y espacios de mas no impiden confirmar", () => {
  assert.equal(nombreConfirmado("mercado san jose", "Mercado San José"), true);
  assert.equal(nombreConfirmado("  MERCADO   SAN JOSÉ  ", "Mercado San José"), true);
  assert.equal(nombreConfirmado("Mercado San Jose", "Mercado San José"), true);
  assert.equal(nombreConfirmado("Ñandú", "ñandu"), true);
});

test("un nombre incompleto, otro nombre o vacio no confirman", () => {
  assert.equal(nombreConfirmado("Mercado San", "Mercado San José"), false);
  assert.equal(nombreConfirmado("Mercado San José 2", "Mercado San José"), false);
  assert.equal(nombreConfirmado("", "Mercado San José"), false);
  assert.equal(nombreConfirmado("   ", "Mercado San José"), false);
});

test("una comunidad sin nombre nunca se confirma", () => {
  assert.equal(nombreConfirmado("", ""), false);
  assert.equal(nombreConfirmado("   ", "  "), false);
});

// Un arbol, una bandera, una familia unida con ZWJ, un tono de piel, un corazon con su selector y una tecla.
const CON_ADORNOS = ["🌳 Los Héroes", "Los Héroes 🇲🇽", "Los 👨‍👩‍👧 Héroes", "Los Héroes👋🏽", "❤️Los Héroes❤️", "·Los Héroes!·"];

test("los emojis y los signos no hacen falta, y escribirlos tampoco estorba", () => {
  for (const nombre of CON_ADORNOS) {
    assert.equal(nombreConfirmado("los heroes", nombre), true, nombre);
    assert.equal(nombreConfirmado(nombre, nombre), true, nombre);
    assert.equal(nombreConfirmado("los", nombre), false, nombre);
    assert.equal(nombreConfirmado("🌳", nombre), false, nombre);
  }
  // El numero de una tecla si cuenta: es lo que se lee.
  assert.equal(nombreConfirmado("zona 1", "Zona 1️⃣"), true);
  assert.equal(nombreConfirmado("zona", "Zona 1️⃣"), false);
});

test("las letras de adorno se confirman con las del teclado", () => {
  assert.equal(nombreConfirmado("vecinos", "𝓥𝓮𝓬𝓲𝓷𝓸𝓼"), true);
});

test("un nombre de puros emojis se confirma escribiendolos, y con otros no", () => {
  assert.equal(nombreConfirmado("🌳🌳🌳", "🌳🌳🌳"), true);
  assert.equal(nombreConfirmado(" 🌳 🌳🌳 ", "🌳🌳🌳"), true);
  assert.equal(nombreConfirmado("❤🌳🌳", "❤️🌳🌳"), true);
  for (const escrito of ["", "🌳🌳", "🌵🌵🌵", "arboles"]) assert.equal(nombreConfirmado(escrito, "🌳🌳🌳"), false, escrito);
});

test("se pide sin los emojis, y tal cual si no tiene otra cosa", () => {
  assert.equal(nombreParaEscribir("🌳 Los  Héroes 🇲🇽"), "Los Héroes");
  assert.equal(nombreParaEscribir("Café & Té"), "Café & Té");
  assert.equal(nombreParaEscribir("🌳🌳🌳"), "🌳🌳🌳");
});

test("escribir lo que se pide siempre confirma", () => {
  for (const [nombre, pedido] of [
    ["ℹ️ Avisos Centro", "Avisos Centro"],
    ["Vecinos™", "Vecinos"],
    ["Barrio 1️⃣2️⃣", "Barrio 12"],
    ["Vecinos 2️⃣0️⃣2️⃣6️⃣", "Vecinos 2026"],
    // Con un guion que no se ve a media palabra.
    ["Vecinos Uni\u00addos", "Vecinos Unidos"],
  ] as const) {
    assert.equal(nombreParaEscribir(nombre), pedido);
    assert.equal(nombreConfirmado(pedido, nombre), true, nombre);
  }
  // Con cualquier emoji: algunos se vuelven letras al normalizar.
  for (let codigo = 0; codigo <= 0x1ffff; codigo += 1) {
    const signo = String.fromCodePoint(codigo);
    if (!/\p{Extended_Pictographic}/u.test(signo)) continue;
    for (const nombre of [`${signo} Avisos`, `Avisos${signo}Centro`]) {
      assert.equal(nombreConfirmado(nombreParaEscribir(nombre), nombre), true, `U+${codigo.toString(16)}: ${nombre}`);
    }
  }
});

test("dice que falta, palabra por palabra, con el nombre como se escribe", () => {
  const nombre = "🌳 Vecinos de Angelópolis";
  assert.equal(loQueFalta("vecinos", nombre), "Falta: de Angelópolis");
  assert.equal(loQueFalta("Vecinos de", nombre), "Falta: Angelópolis");
  // A media palabra, esa todavia falta entera.
  assert.equal(loQueFalta("vecinos de ange", nombre), "Falta: Angelópolis");
  assert.equal(loQueFalta("ve", nombre), "Falta: Vecinos de Angelópolis");
  assert.equal(loQueFalta("🌳", nombre), "Falta: Vecinos de Angelópolis");
});

test("si no va igual dice como es, y calla si no se ha escrito nada o si ya coincide", () => {
  const nombre = "🌳 Vecinos de Angelópolis";
  assert.equal(loQueFalta("vecinas", nombre), "No es igual. Escríbelo así: Vecinos de Angelópolis");
  assert.equal(loQueFalta("vecinos de angelopolis 2", nombre), "No es igual. Escríbelo así: Vecinos de Angelópolis");
  assert.equal(loQueFalta("🌵", "🌳🌳🌳"), "No es igual. Escríbelo así: 🌳🌳🌳");
  for (const escrito of ["", "  ", "vecinos de angelopolis", "VECINOS  DE ANGELÓPOLIS 🌳"]) assert.equal(loQueFalta(escrito, nombre), null, escrito);
});

test("mientras no se active el boton, siempre hay algo escrito que diga por que", () => {
  for (const nombre of [...CON_ADORNOS, "🌳🌳🌳", "Café & Té", "½ Tianguis", "𝓥𝓮𝓬𝓲𝓷𝓸𝓼 unidos", "1er. Barrio #7"]) {
    for (let letras = 1; letras <= nombre.length; letras += 1) {
      const escrito = nombre.slice(0, letras);
      if (!escrito.trim()) continue;
      assert.equal(loQueFalta(escrito, nombre) === null, nombreConfirmado(escrito, nombre), `${nombre} → ${escrito}`);
    }
  }
});

test("normalizar colapsa espacios internos y quita los de los bordes", () => {
  assert.equal(normalizarNombreConfirmacion("\tLos  Héroes\n"), "los heroes");
});
