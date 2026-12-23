import assert from "node:assert/strict";
import { test } from "node:test";
import { juntarSenales } from "./juntar-senales";

test("se corta con la primera que se corte, y con su motivo", () => {
  const [una, otra] = [new AbortController(), new AbortController()];
  const juntas = juntarSenales([una.signal, undefined, otra.signal]);
  assert.equal(juntas.aborted, false);
  const motivo = new Error("se cancelo");
  otra.abort(motivo);
  una.abort(new Error("tarde"));
  assert.equal(juntas.reason, motivo);
});

test("con una ya cortada, nace cortada", () => {
  const motivo = new Error("antes");
  assert.equal(juntarSenales([new AbortController().signal, AbortSignal.abort(motivo)]).reason, motivo);
});
