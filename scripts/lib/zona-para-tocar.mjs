/**
 * Lo que encuentra un dedo alrededor de cada control, y no la caja que se ve: crece desde su centro mientras siga siendo
 * suyo. `ajenos` cuenta los puntos de ese rectangulo que tocan otro control. Al medir se pierde menos de un pixel.
 *
 * Corre dentro de la pagina: `await enlaces.evaluateAll(zonasParaTocar)`.
 * @param {Element[]} controles
 */
export function zonasParaTocar(controles) {
  return controles.map((control) => {
    control.scrollIntoView({ block: "center", behavior: "instant" });
    const caja = control.getBoundingClientRect();
    const [x, y] = [caja.left + caja.width / 2, caja.top + caja.height / 2];
    const esSuyo = (px, py) => control.contains(document.elementFromPoint(px, py));
    const esDeOtro = (px, py) => {
      const suyo = document.elementFromPoint(px, py)?.closest("a, button, input, select, textarea, label");
      return suyo != null && suyo !== control;
    };
    const hasta = (dx, dy) => {
      let n = 0;
      while (n < 300 && esSuyo(x + dx * (n + 0.25), y + dy * (n + 0.25))) n += 0.25;
      return n;
    };
    const [izquierda, derecha, arriba, abajo] = [hasta(-1, 0), hasta(1, 0), hasta(0, -1), hasta(0, 1)];
    let ajenos = 0;
    for (let px = x - izquierda; px <= x + derecha; px += 2) {
      for (let py = y - arriba; py <= y + abajo; py += 2) if (esDeOtro(px, py)) ajenos += 1;
    }
    return { nombre: control.getAttribute("aria-label") ?? control.textContent, ancho: izquierda + derecha, alto: arriba + abajo, ajenos, seVe: caja.height };
  });
}

/**
 * Los que se tocan en menos de 44 px, o donde se encima otro.
 * @param {ReturnType<typeof zonasParaTocar>} zonas
 */
export const faltaZona = (zonas) => zonas.filter(({ ancho, alto, ajenos }) => ancho < 43 || alto < 43 || ajenos > 0);
