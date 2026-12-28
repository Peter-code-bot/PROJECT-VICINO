/** El tope de peso de la primera visita, sin Chrome: con que cifras pasa y que dice cuando no. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { MEDIDAS, revisarPeso } from "./tope-de-peso";

const con = (pesaba: number | null) => ({
  Entrar: { pesaba, cuenta: "todo" },
  Inicio: { pesaba, cuenta: "su código" },
});

test("hasta 10 % más pasa, y si adelgaza también", () => {
  for (const ahora of [500, 1_000, 1_100]) assert.doesNotThrow(() => revisarPeso("Inicio", ahora, con(1_000)), String(ahora));
});

test("arriba del tope dice la pantalla, cuánto era, cuánto es y cómo subirlo a propósito", () => {
  assert.throws(() => revisarPeso("Inicio", 1_101, con(1_000)), ({ message }: Error) => {
    for (const parte of ["Inicio", "su código", "pesaba 1000 kB", "pesa 1101 kB", "tope es 1100 kB", "MEDIDAS.Inicio.pesaba = 1101", "lib/pruebas/tope-de-peso.ts"]) {
      assert.ok(message.includes(parte), `falta «${parte}» en: ${message}`);
    }
    return true;
  });
});

test("cada pantalla se compara con lo suyo", () => {
  const medidas = { ...con(1_000), Entrar: { pesaba: 100, cuenta: "todo" } };
  assert.doesNotThrow(() => revisarPeso("Inicio", 1_000, medidas));
  assert.throws(() => revisarPeso("Entrar", 1_000, medidas), /Entrar pesa de más/);
});

test("sin cifra no hay verde: dice cuál hay que anotar", () => {
  assert.throws(() => revisarPeso("Entrar", 812, con(null)), /Falta anotar cuánto pesa Entrar[\s\S]*MEDIDAS\.Entrar\.pesaba = 812/);
});

test("la prueba de Chrome revisa todas las pantallas que tienen tope", () => {
  const prueba = readFileSync(new URL("../../tests/primera-visita.spec.ts", import.meta.url), "utf8");
  for (const pantalla of Object.keys(MEDIDAS)) {
    assert.match(prueba, new RegExp(`^ {2}revisarPeso\\("${pantalla}", `, "m"), pantalla);
  }
});
