import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { test } from "node:test";
import { juntarSenales } from "./juntar-senales";

const colgados = (senal: AbortSignal) => getEventListeners(senal, "abort").length;

test("se corta con la primera que se corte, y con su motivo", () => {
  const [una, otra] = [new AbortController(), new AbortController()];
  const { signal } = juntarSenales([una.signal, undefined, otra.signal]);
  assert.equal(signal.aborted, false);
  const motivo = new Error("se cancelo");
  otra.abort(motivo);
  una.abort(new Error("tarde"));
  assert.equal(signal.reason, motivo);
  assert.deepEqual([colgados(una.signal), colgados(otra.signal)], [0, 0]);
});

test("con una ya cortada, nace cortada", () => {
  const motivo = new Error("antes");
  const larga = new AbortController();
  assert.equal(juntarSenales([larga.signal, AbortSignal.abort(motivo)]).signal.reason, motivo);
  assert.equal(juntarSenales([AbortSignal.abort(motivo), larga.signal]).signal.reason, motivo);
  assert.equal(colgados(larga.signal), 0);
});

test("al soltarla no queda nada en las que duran más, y sin cortar lo que se pidió con ella", () => {
  const [larga, corta] = [new AbortController(), new AbortController()];
  const { signal, soltar } = juntarSenales([larga.signal, corta.signal]);
  assert.deepEqual([colgados(larga.signal), colgados(corta.signal)], [1, 1]);
  soltar();
  assert.deepEqual([colgados(larga.signal), colgados(corta.signal), signal.aborted], [0, 0, false]);
});
