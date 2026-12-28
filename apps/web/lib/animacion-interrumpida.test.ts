/**
 * Al volver a abrir una hoja mientras se cierra, la animacion de cierre se
 * detiene y empieza la de apertura. Si la de cierre ya debia haber terminado
 * (un cuadro lento basta), su aviso de fin llegaba despues de empezar la otra y
 * el valor se olvidaba de ella: nadie la detenia y dos animaciones escribian la
 * posicion. La hoja quedaba abierta y fuera de la pantalla, con el fondo oscuro
 * encima.
 *
 * El arreglo vive en patches/motion-dom@12.43.0.patch: es el que trae motion-dom
 * desde la 14. Si al subir framer-motion el parche deja de aplicar, basta con
 * que esta prueba siga en verde para borrarlo.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { JSAnimation, motionValue } from "framer-motion";

const espera = (ms: number) => new Promise((sigue) => setTimeout(sigue, ms));

/** Un reloj que nunca pinta: la animacion solo avanza cuando alguien la detiene. */
const sinCuadros = () => ({ start() {}, stop() {}, now: () => performance.now() });

function animacion(valor: ReturnType<typeof motionValue<number>>, desde: number, hasta: number, duration: number, onStop = () => {}) {
  return (termina: () => void) => new JSAnimation({
    keyframes: [desde, hasta], duration, ease: "linear", motionValue: valor,
    onUpdate: (v: number) => valor.set(v), onComplete: termina, onStop, driver: sinCuadros,
  });
}

for (const [caso, pausa] of [["ya habia terminado", 40], ["iba a la mitad", 5]] as const) {
  test(`la animacion nueva sigue siendo la del valor cuando la anterior ${caso}`, async () => {
    const y = motionValue(0);
    let detenida = false;
    void y.start(animacion(y, 0, 100, 20));
    await espera(pausa);
    void y.start(animacion(y, 100, 0, 60_000, () => { detenida = true; }));
    await espera(0);
    assert.equal(y.isAnimating(), true, "el valor olvido la animacion nueva");
    y.stop();
    assert.equal(detenida, true, "nadie detuvo la animacion nueva");
  });
}

test("al terminar sola, el valor queda libre y avisa", async () => {
  const y = motionValue(0);
  let avisos = 0;
  y.on("animationComplete", () => { avisos += 1; });
  let termina = () => {};
  const fin = y.start((listo) => { termina = listo; return { stop() {} } as never; });
  assert.equal(y.isAnimating(), true);
  termina();
  await fin;
  assert.equal(y.isAnimating(), false);
  assert.equal(avisos, 1);
});
