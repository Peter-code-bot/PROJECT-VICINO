/** «hace 5 minutos»: lo que ya paso nunca se lee en el futuro, aunque los relojes no coincidan. */
import assert from "node:assert/strict";
import test from "node:test";
import { formatRelativeTime } from "@vicino/shared";

const MINUTO = 60_000;
const desdeAhora = (ms: number) => formatRelativeTime(new Date(Date.now() + ms));

test("una fecha adelantada por el reloj dice «ahora»", () => {
  for (const adelanto of [20_000, 2 * MINUTO, 59 * MINUTO, 3 * 60 * MINUTO, 26 * 60 * MINUTO]) {
    assert.equal(desdeAhora(adelanto), "ahora", `${adelanto / MINUTO} min`);
  }
});

test("lo que ya paso se sigue leyendo igual", () => {
  assert.equal(desdeAhora(-20_000), "ahora");
  assert.equal(desdeAhora(-MINUTO), "hace 1 minuto");
  assert.equal(desdeAhora(-5 * MINUTO), "hace 5 minutos");
  assert.equal(desdeAhora(-3 * 60 * MINUTO), "hace 3 horas");
  assert.equal(desdeAhora(-24 * 60 * MINUTO), "ayer");
  assert.equal(formatRelativeTime("2026-01-01T03:00:00Z"), "31 dic 2025");
});
