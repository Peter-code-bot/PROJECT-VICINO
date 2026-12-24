/**
 * Los avisos del chat multicuentas, letra por letra. Los fija el brief de la
 * tarea 10 (openspec/changes/chat-multicuentas/plan.md) y los reusan las
 * tareas 12 a 16: si uno cambia aqui, cambia en toda la interfaz.
 */
import assert from "node:assert/strict";
import test from "node:test";
import * as textos from "./textos-de-cuenta";
import {
  COMPROBANDO_LA_CUENTA,
  CUENTA_YA_NO_ESTA,
  NO_LLEGARON_MAS_CHATS,
  cambiaParaHacerlo,
  cambiarA,
  escribeComo,
  etiquetaNoLeidos,
  noPudimosCargar,
  paraCuenta,
  respondesComo,
  sesionVencida,
  ventasSeManejanDesde,
} from "./textos-de-cuenta";

const LUPE = "Tacos Lupe";

test("cada aviso dice exactamente su texto", () => {
  assert.equal(respondesComo(LUPE), "Respondes como Tacos Lupe");
  assert.equal(escribeComo(LUPE), "Escribe como Tacos Lupe…");
  assert.equal(paraCuenta(LUPE), "Para Tacos Lupe · ");
  assert.equal(cambiaParaHacerlo(LUPE), "Cambia a Tacos Lupe para hacer esto");
  assert.equal(sesionVencida(LUPE), "La sesión de Tacos Lupe venció. Vuelve a entrar.");
  assert.equal(noPudimosCargar(LUPE), "No pudimos cargar los chats de Tacos Lupe. Reintentando.");
  assert.equal(NO_LLEGARON_MAS_CHATS, "No pudimos cargar más chats. Inténtalo de nuevo.");
  assert.equal(CUENTA_YA_NO_ESTA, "Esa cuenta ya no está en este dispositivo.");
  assert.equal(etiquetaNoLeidos(3), "3 no leídos");
});

test("el chat de otra cuenta: ventas, el boton de cambiar y la comprobacion de la cuenta (tarea 16)", () => {
  assert.equal(ventasSeManejanDesde(LUPE), "Las ventas de este chat se manejan desde Tacos Lupe.");
  assert.equal(cambiarA(LUPE), "Cambiar a Tacos Lupe");
  assert.equal(COMPROBANDO_LA_CUENTA, "Comprobando la cuenta");
  for (const texto of [ventasSeManejanDesde(LUPE), cambiarA(LUPE)]) {
    assert.equal(texto, texto.normalize("NFC"), texto);
  }
});

test("la etiqueta de conteo va en singular con 1 y en plural con 2", () => {
  assert.equal(etiquetaNoLeidos(1), "1 no leído");
  assert.equal(etiquetaNoLeidos(2), "2 no leídos");
});

test("los signos son los tipograficos y los acentos van compuestos", () => {
  // Un solo caracter de puntos suspensivos (U+2026), no tres puntos.
  assert.ok(escribeComo(LUPE).endsWith("…"));
  assert.ok(!escribeComo(LUPE).includes("..."));
  // Punto medio (U+00B7) entre dos espacios normales, y el espacio final.
  assert.ok(paraCuenta(LUPE).endsWith(" · "));
  // NFC: «ó» es un caracter, no una «o» con el acento aparte. Si no, el mismo
  // texto no coincide al compararlo ni al buscarlo.
  for (const texto of [sesionVencida(LUPE), CUENTA_YA_NO_ESTA, etiquetaNoLeidos(2)]) {
    assert.equal(texto, texto.normalize("NFC"), texto);
  }
});

test("el nombre de la cuenta va tal cual, sin recortes ni comillas", () => {
  const raro = "  @lupe_2 <b>  ";
  assert.equal(respondesComo(raro), `Respondes como ${raro}`);
  assert.equal(sesionVencida(raro), `La sesión de ${raro} venció. Vuelve a entrar.`);
});

test("la etiqueta de conteo no termina en «sin leer» con ningun n", () => {
  for (const n of [0, 1, 2, 9, 10, 99, 100, 1234]) {
    const etiqueta = etiquetaNoLeidos(n);
    assert.equal(etiqueta, n === 1 ? "1 no leído" : `${n} no leídos`);
    assert.ok(!etiqueta.endsWith("sin leer"), etiqueta);
  }
});

test("ninguna etiqueta del modulo termina en «sin leer»", () => {
  // Recorre todo lo que exporta el modulo: un texto que se agregue despues
  // tambien queda cubierto. Ni siquiera lo contiene, que es mas que terminar en el.
  const exportados = Object.entries(textos);
  assert.ok(exportados.length >= 8, "faltan textos por exportar");
  for (const [nombre, valor] of exportados) {
    const texto: unknown = typeof valor === "function" ? (valor as (arg: string) => string)("X") : valor;
    assert.equal(typeof texto, "string", nombre);
    assert.ok(!String(texto).includes("sin leer"), `${nombre}: ${String(texto)}`);
  }
});
