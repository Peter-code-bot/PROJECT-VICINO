/**
 * diferenciaDeCuentas: que vivos abre y cuales cierra use-no-leidos-cuentas.ts
 * cuando cambia el conjunto de dormidas. Solo las cuentas que cambian; la
 * pasada de hidratacion (sin cuentas) no suelta a nadie.
 * Spec: openspec/changes/chat-multicuentas/design.md, D13 y D14.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { diferenciaDeCuentas } from "./diferencia-de-cuentas";

const A = "aaaaaaaa-0000-4000-8000-00000000000a";
const B = "bbbbbbbb-0000-4000-8000-00000000000b";
const C = "cccccccc-0000-4000-8000-00000000000c";

test("la pasada de hidratacion, sin cuentas, no abre ni suelta nada", () => {
  assert.deepEqual(diferenciaDeCuentas([], []), { entran: [], salen: [] });
});

test("la primera pasada con cuentas solo abre: no suelta a nadie", () => {
  assert.deepEqual(diferenciaDeCuentas([], [B, C]), { entran: [B, C], salen: [] });
});

test("un cambio de cuenta toca solo las que cambian: la que sigue no se reabre", () => {
  // A pasa a dormir y B despierta; C sigue dormida y su vivo no se toca.
  assert.deepEqual(diferenciaDeCuentas([B, C], [A, C]), { entran: [A], salen: [B] });
});

test("el mismo conjunto en otro orden no cambia nada", () => {
  assert.deepEqual(diferenciaDeCuentas([B, C], [C, B]), { entran: [], salen: [] });
});

test("si ya no queda ninguna dormida, salen todas", () => {
  assert.deepEqual(diferenciaDeCuentas([B, C], []), { entran: [], salen: [B, C] });
});

test("acepta los ids de un Map de vivos abiertos", () => {
  const abiertas = new Map<string, () => void>([[B, () => {}]]);
  assert.deepEqual(diferenciaDeCuentas(abiertas.keys(), [C]), { entran: [C], salen: [B] });
});
