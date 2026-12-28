/**
 * Vuelve a pedir solo lo que falló por la señal, con pausas que crecen.
 *
 * «online» no alcanza: con poca señal el teléfono nunca deja de creerse conectado, y lo que falló se quedaba así hasta
 * que alguien tocara un botón. Con la pantalla tapada no se pide nada; se pide al volver a ella.
 */
const PAUSAS_MS = [4_000, 10_000, 20_000, 30_000];

export interface ReintentoSolo {
  /** Falló: deja puesto el siguiente intento, en lugar del que hubiera. */
  fallo: () => void;
  /** Salió bien: el próximo fallo empieza otra vez por la pausa corta. */
  exito: () => void;
  /** Quita el intento que estuviera puesto: ya hay otro en camino, o se salió de la pantalla. */
  parar: () => void;
}

export function reintentoSolo(intentar: () => void): ReintentoSolo {
  let fallos = 0;
  let quitar = () => {};

  const parar = () => {
    quitar();
    quitar = () => {};
  };
  const toca = () => {
    parar();
    if (document.visibilityState !== "hidden") {
      intentar();
      return;
    }
    document.addEventListener("visibilitychange", toca);
    quitar = () => document.removeEventListener("visibilitychange", toca);
  };

  return {
    fallo: () => {
      parar();
      const reloj = setTimeout(toca, PAUSAS_MS[Math.min(fallos, PAUSAS_MS.length - 1)]);
      quitar = () => clearTimeout(reloj);
      fallos += 1;
    },
    exito: () => {
      parar();
      fallos = 0;
    },
    parar,
  };
}
