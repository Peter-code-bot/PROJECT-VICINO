/**
 * La pista de cuenta de un chat (pista-de-cuenta.ts): que cuenta guardada abre
 * /chat/<chatId> cuando la activa no participa (D9 de design.md). Con un
 * `window` falso; nada sale del proceso.
 */
import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import { instalarWindowFalso, type WindowFalso } from "@/lib/cuentas/pruebas-entorno";
import { PREFIJO_PISTA, borrarPista, borrarPistasDeCuenta, guardarPista, leerPista } from "./pista-de-cuenta";
import { readChatViewState, saveChatDraft } from "./view-state";

const B = "00000000-0000-4000-8000-00000000000b";
const C = "00000000-0000-4000-8000-00000000000c";
const CHAT_1 = "10000000-0000-4000-8000-000000000001";
const CHAT_2 = "10000000-0000-4000-8000-000000000002";
const CHAT_3 = "10000000-0000-4000-8000-000000000003";

let ventana: WindowFalso;
beforeEach(() => {
  ventana = instalarWindowFalso();
});

test("guardar, leer y borrar con la llave vicino_chat_cuenta:<id>", () => {
  assert.equal(PREFIJO_PISTA, "vicino_chat_cuenta:");
  assert.equal(leerPista(CHAT_1), null);

  guardarPista(CHAT_1, B);
  assert.deepEqual([...ventana.sessionStorage.datos], [[`vicino_chat_cuenta:${CHAT_1}`, B]]);
  // Muere con la pestaña: nunca en localStorage.
  assert.equal(ventana.localStorage.length, 0);
  assert.equal(leerPista(CHAT_1), B);
  assert.equal(leerPista(CHAT_2), null);

  // Otro toque en la misma fila, ya como otra cuenta, la reemplaza.
  guardarPista(CHAT_1, C);
  assert.equal(leerPista(CHAT_1), C);

  guardarPista(CHAT_2, B);
  borrarPista(CHAT_1);
  assert.equal(leerPista(CHAT_1), null);
  assert.deepEqual([...ventana.sessionStorage.datos], [[`vicino_chat_cuenta:${CHAT_2}`, B]]);

  // Un valor vacio no es una cuenta.
  ventana.sessionStorage.datos.set(`vicino_chat_cuenta:${CHAT_1}`, "");
  assert.equal(leerPista(CHAT_1), null);
});

test("almacenamiento que lanza: leer da null sin lanzar", () => {
  guardarPista(CHAT_1, B);
  ventana.sessionStorage.lanzar = true;

  assert.equal(leerPista(CHAT_1), null);
  assert.doesNotThrow(() => guardarPista(CHAT_2, B));
  assert.doesNotThrow(() => borrarPista(CHAT_1));
  // Sin respaldo en memoria: lo que no se pudo guardar no aparece despues.
  ventana.sessionStorage.lanzar = false;
  assert.equal(leerPista(CHAT_2), null);
  assert.equal(leerPista(CHAT_1), B);
});

test("sin window (render del servidor): nada lanza y leer da null", () => {
  delete (globalThis as { window?: unknown }).window;

  assert.doesNotThrow(() => guardarPista(CHAT_1, B));
  assert.equal(leerPista(CHAT_1), null);
  assert.doesNotThrow(() => borrarPista(CHAT_1));
  assert.doesNotThrow(() => borrarPistasDeCuenta(B));
});

test("borrarPistasDeCuenta borra todas las pistas de esa cuenta y nada más", () => {
  guardarPista(CHAT_1, B);
  guardarPista(CHAT_2, C);
  guardarPista(CHAT_3, B);
  // Lo que no es una pista no se toca, aunque valga lo mismo.
  ventana.sessionStorage.datos.set("otra_cosa", B);

  borrarPistasDeCuenta(B);

  assert.equal(leerPista(CHAT_1), null);
  assert.equal(leerPista(CHAT_3), null);
  assert.equal(leerPista(CHAT_2), C);
  assert.deepEqual(
    [...ventana.sessionStorage.datos].sort(),
    [["otra_cosa", B], [`vicino_chat_cuenta:${CHAT_2}`, C]],
  );
  // Sin pistas de esa cuenta no pasa nada.
  assert.doesNotThrow(() => borrarPistasDeCuenta(B));
  assert.equal(ventana.sessionStorage.datos.size, 2);
});

test("borrarPistasDeCuenta con almacenamiento que lanza no lanza", () => {
  guardarPista(CHAT_1, B);
  ventana.sessionStorage.lanzar = true;
  assert.doesNotThrow(() => borrarPistasDeCuenta(B));
});

for (const bloqueado of [false, true]) {
  test(`borrarPistasDeCuenta olvida lo que esa cuenta dejó a medio escribir, y nada más${bloqueado ? ": también sin almacenamiento" : ""}`, () => {
    for (const cuenta of [B, C]) for (const chat of [CHAT_1, CHAT_2]) saveChatDraft(cuenta, chat, "¿Lo tienes en azul?");
    ventana.sessionStorage.lanzar = bloqueado;
    borrarPistasDeCuenta(B);
    assert.deepEqual([B, C].map((cuenta) => [CHAT_1, CHAT_2].map((chat) => readChatViewState(cuenta, chat)?.draft)), [
      [undefined, undefined],
      ["¿Lo tienes en azul?", "¿Lo tienes en azul?"],
    ]);
  });
}
