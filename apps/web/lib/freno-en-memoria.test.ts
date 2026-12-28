import assert from "node:assert/strict";
import test from "node:test";
import { frenoEnMemoria } from "./freno-en-memoria";

test("deja pasar hasta el tope y rechaza el resto dentro de la ventana", () => {
  const freno = frenoEnMemoria({ tope: 3, ventanaMs: 60_000 });
  const t = 1_000_000;
  assert.equal(freno.permitir("ip-a", t), true);
  assert.equal(freno.permitir("ip-a", t + 100), true);
  assert.equal(freno.permitir("ip-a", t + 200), true);
  assert.equal(freno.permitir("ip-a", t + 300), false, "la cuarta en la misma ventana se rechaza");
});

test("cada identificador tiene su propia cuota", () => {
  const freno = frenoEnMemoria({ tope: 1, ventanaMs: 60_000 });
  const t = 2_000_000;
  assert.equal(freno.permitir("ip-b", t), true);
  assert.equal(freno.permitir("ip-b", t + 10), false);
  assert.equal(freno.permitir("ip-c", t + 20), true, "otra IP no hereda el rechazo");
});

test("la ventana desliza: pasada la ventana vuelve a haber hueco", () => {
  const freno = frenoEnMemoria({ tope: 2, ventanaMs: 10_000 });
  const t = 3_000_000;
  assert.equal(freno.permitir("ip-d", t), true);
  assert.equal(freno.permitir("ip-d", t + 1_000), true);
  assert.equal(freno.permitir("ip-d", t + 2_000), false);
  assert.equal(freno.permitir("ip-d", t + 12_000), true, "la primera ya salio de la ventana");
});

test("una rafaga a caballo del corte no pasa como dos ventanas distintas", () => {
  const freno = frenoEnMemoria({ tope: 2, ventanaMs: 10_000 });
  const t = 4_000_000;
  assert.equal(freno.permitir("ip-e", t + 9_000), true);
  assert.equal(freno.permitir("ip-e", t + 9_500), true);
  // Con ventana FIJA esto caeria en el tramo siguiente y pasaria; con ventana
  // deslizante las dos anteriores siguen contando.
  assert.equal(freno.permitir("ip-e", t + 10_500), false);
});

test("devolver suelta el intento que se gasto y nada mas", () => {
  const freno = frenoEnMemoria({ tope: 2, ventanaMs: 60_000 });
  const t = 5_000_000;
  assert.equal(freno.permitir("cuenta-a", t), true);
  assert.equal(freno.permitir("cuenta-a", t + 1_000), true);
  assert.equal(freno.permitir("cuenta-a", t + 2_000), false);
  freno.devolver("cuenta-a", t + 1_000);
  assert.equal(freno.permitir("cuenta-a", t + 3_000), true, "el hueco devuelto se puede usar");
  assert.equal(freno.permitir("cuenta-a", t + 3_500), false, "y solo era uno");
});

test("devolver lo que no se gasto no regala cupo", () => {
  const freno = frenoEnMemoria({ tope: 1, ventanaMs: 60_000 });
  const t = 6_000_000;
  freno.devolver("cuenta-b", t);
  assert.equal(freno.permitir("cuenta-b", t), true);
  freno.devolver("cuenta-b", t + 30_000);
  freno.devolver("cuenta-c", t);
  assert.equal(freno.permitir("cuenta-b", t + 100), false, "sigue contando el gastado");
});

test("al llenarse olvida a quien lleva mas sin venir, no a quien sigue insistiendo", () => {
  const freno = frenoEnMemoria({ tope: 1, ventanaMs: 60_000 });
  const t = 5_000_000;
  assert.equal(freno.permitir("insiste", t), true);
  for (let n = 0; n < 12_000; n += 1) {
    freno.permitir(`de-paso-${n}`, t + 10);
    if (n % 1_000 === 0) assert.equal(freno.permitir("insiste", t + 10), false, `tras ${n}`);
  }
});
