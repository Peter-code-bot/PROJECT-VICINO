import assert from "node:assert/strict";
import test from "node:test";
import {
  aUtcDesdePuebla,
  diaAnterior,
  diaSiguiente,
  finDelEvento,
  formatoFechaHoraPuebla,
  formatoFechaPuebla,
  formatoHoraPuebla,
  partesEnPuebla,
} from "./hora-puebla";

test("Puebla a UTC y de vuelta", () => {
  const iso = aUtcDesdePuebla("2026-12-24", "19:30");
  assert.equal(iso, "2026-12-25T01:30:00.000Z");
  assert.deepEqual(partesEnPuebla(iso), { fecha: "2026-12-24", hora: "19:30" });
  // Cruza el cambio de dia hacia atras: 02:00 UTC es 20:00 del dia anterior.
  assert.deepEqual(partesEnPuebla("2026-03-01T02:00:00.000Z"), { fecha: "2026-02-28", hora: "20:00" });
  assert.equal(aUtcDesdePuebla("2026-07-01", "00:00"), "2026-07-01T06:00:00.000Z");
});

test("aUtcDesdePuebla rechaza formatos invalidos", () => {
  assert.throws(() => aUtcDesdePuebla("24/12/2026", "19:30"));
  assert.throws(() => aUtcDesdePuebla("2026-12-24", "7:30"));
  assert.throws(() => aUtcDesdePuebla("2026-02-30", "10:00"));
  assert.throws(() => aUtcDesdePuebla("2026-12-24", "24:00"));
});

test("formato DD/MM/YYYY y 12 h", () => {
  const iso = "2026-12-25T01:30:00.000Z";
  assert.equal(formatoFechaPuebla(iso), "24/12/2026");
  assert.equal(formatoHoraPuebla(iso), "7:30 p.m.");
  assert.equal(formatoFechaHoraPuebla(iso), "24/12/2026, 7:30 p.m.");
  assert.equal(formatoHoraPuebla(aUtcDesdePuebla("2026-12-24", "00:05")), "12:05 a.m.");
  assert.equal(formatoHoraPuebla(aUtcDesdePuebla("2026-12-24", "12:00")), "12:00 p.m.");
  assert.equal(formatoHoraPuebla(aUtcDesdePuebla("2026-12-24", "09:07")), "9:07 a.m.");
});

test("el dia anterior y el siguiente, tambien al cambiar de mes, de año y en bisiesto", () => {
  for (const [dia, siguiente] of [
    ["2026-12-22", "2026-12-23"], ["2026-12-31", "2027-01-01"], ["2027-02-28", "2027-03-01"],
    ["2028-02-28", "2028-02-29"], ["2028-02-29", "2028-03-01"],
  ] as const) {
    assert.equal(diaSiguiente(dia), siguiente);
    assert.equal(diaAnterior(siguiente), dia);
  }
});

test("fin por defecto: 4 h despues del inicio", () => {
  assert.equal(finDelEvento("2026-12-25T01:30:00.000Z", null), "2026-12-25T05:30:00.000Z");
  assert.equal(
    finDelEvento("2026-12-25T01:30:00.000Z", "2026-12-25T03:00:00.000Z"),
    "2026-12-25T03:00:00.000Z",
  );
});
