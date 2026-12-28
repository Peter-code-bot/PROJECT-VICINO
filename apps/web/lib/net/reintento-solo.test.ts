/** Lo que falló por la señal se vuelve a pedir solo, cada vez más espaciado y solo con la pantalla a la vista. */
import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { cargarReal } from "../pruebas/cargar-real";

const SEGUNDO = 1_000;

beforeEach(() => mock.timers.enable({ apis: ["setTimeout"] }));
afterEach(() => mock.timers.reset());

async function preparar() {
  const documento = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const { reintentoSolo } = await cargarReal<typeof import("./reintento-solo")>("lib/net/reintento-solo.ts", { globales: { document: documento } });
  let intentos = 0;
  const reintento = reintentoSolo(() => { intentos += 1; });
  return {
    reintento,
    intentos: () => intentos,
    pasan: (segundos: number) => mock.timers.tick(segundos * SEGUNDO),
    ponerVista: (estado: "visible" | "hidden") => {
      documento.visibilityState = estado;
      documento.dispatchEvent(new Event("visibilitychange"));
    },
  };
}

test("las pausas crecen: 4, 10, 20 y luego cada 30 segundos", async () => {
  const { reintento, intentos, pasan } = await preparar();
  let hechos = 0;
  for (const pausa of [4, 10, 20, 30, 30, 30]) {
    reintento.fallo();
    pasan(pausa - 1);
    assert.equal(intentos(), hechos, `antes de ${pausa} s`);
    pasan(1);
    hechos += 1;
    assert.equal(intentos(), hechos, `a los ${pausa} s`);
  }
  pasan(300);
  assert.equal(intentos(), hechos, "un fallo, un intento: el siguiente lo pone el que falle");
});

test("si sale bien, se quita el intento puesto y el próximo fallo empieza por la pausa corta", async () => {
  const { reintento, intentos, pasan } = await preparar();
  for (const pausa of [4, 10]) { reintento.fallo(); pasan(pausa); }
  reintento.fallo();
  reintento.exito();
  pasan(300);
  assert.equal(intentos(), 2);
  reintento.fallo();
  pasan(4);
  assert.equal(intentos(), 3);
});

test("dos fallos seguidos dejan un solo intento, y parar lo quita sin olvidar cuántos van", async () => {
  const { reintento, intentos, pasan } = await preparar();
  reintento.fallo();
  reintento.fallo();
  pasan(4);
  assert.equal(intentos(), 0, "el primero ya no cuenta");
  pasan(6);
  assert.equal(intentos(), 1);
  reintento.fallo();
  reintento.parar();
  pasan(300);
  assert.equal(intentos(), 1);
  reintento.fallo();
  pasan(29);
  assert.equal(intentos(), 1);
  pasan(1);
  assert.equal(intentos(), 2);
});

test("con la pantalla tapada no pide nada: pide al volver a ella, una vez", async () => {
  const { reintento, intentos, pasan, ponerVista } = await preparar();
  reintento.fallo();
  ponerVista("hidden");
  pasan(300);
  assert.equal(intentos(), 0);
  ponerVista("hidden");
  assert.equal(intentos(), 0, "sigue tapada");
  ponerVista("visible");
  assert.equal(intentos(), 1);
  ponerVista("hidden");
  ponerVista("visible");
  assert.equal(intentos(), 1);

  reintento.fallo();
  ponerVista("hidden");
  pasan(300);
  reintento.parar();
  ponerVista("visible");
  assert.equal(intentos(), 1, "al salir de la pantalla tampoco se queda esperando");
});
