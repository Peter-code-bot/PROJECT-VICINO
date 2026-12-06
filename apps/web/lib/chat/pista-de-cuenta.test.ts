/**
 * La pista de cuenta de un chat (pista-de-cuenta.ts): que cuenta guardada abre
 * /chat/<chatId> cuando la activa no participa (D9 de design.md). Con un
 * `window` falso; nada sale del proceso.
 */
import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import { instalarWindowFalso, type WindowFalso } from "@/lib/cuentas/pruebas-entorno";
import { PREFIJO_PISTA, borrarPista, guardarPista, leerPista } from "./pista-de-cuenta";

const B = "00000000-0000-4000-8000-00000000000b";
const C = "00000000-0000-4000-8000-00000000000c";
const CHAT_1 = "10000000-0000-4000-8000-000000000001";
const CHAT_2 = "10000000-0000-4000-8000-000000000002";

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
});
