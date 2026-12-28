"use client";

import { useEffect, useRef } from "react";

const PAUSA_MS = 5_000;
/** Pasado este rato se pregunta mas despacio. */
const SEGUIDO_MS = 10 * 60_000;
const PAUSA_LARGA_MS = 30_000;
/** Y pasado este, ya no se pregunta: el codigo de entrega dura lo mismo. */
const TOPE_MS = 60 * 60_000;
/** Una lectura son hasta tres consultas, y cada una se corta a los 15 segundos: despues de esto ya no va a llegar. */
const LECTURA_PERDIDA_MS = 45_000;

/**
 * Vuelve a leer mientras algo esta en un estado que dura poco y del que no llega ningun aviso.
 *
 * `espera` nombra lo que se espera: con null no se pregunta nada, y si cambia el tope empieza otra vez. `leido` es la
 * ultima lectura y la pausa se cuenta desde que llega: pedir otra descarta la que viene en camino, y con mala señal un
 * reloj fijo no dejaria llegar ninguna. Con la pantalla tapada no se pide nada; al volver a ella se sigue.
 */
export function useVolverALeer(espera: string | null, leido: unknown, leer: () => void): void {
  const desde = useRef(0);
  // Va antes que el otro efecto, que ya cuenta desde aqui.
  useEffect(() => {
    desde.current = Date.now();
  }, [espera]);

  useEffect(() => {
    if (espera === null) return;
    let reloj: ReturnType<typeof setTimeout> | undefined;
    const programar = (pausa: number) => {
      clearTimeout(reloj);
      reloj = setTimeout(toca, pausa);
    };
    const toca = () => {
      if (document.visibilityState === "hidden" || Date.now() - desde.current >= TOPE_MS) return;
      leer();
      programar(LECTURA_PERDIDA_MS);
    };
    const alVerse = () => {
      if (document.visibilityState === "hidden") return;
      desde.current = Date.now();
      programar(PAUSA_MS);
    };
    programar(Date.now() - desde.current < SEGUIDO_MS ? PAUSA_MS : PAUSA_LARGA_MS);
    document.addEventListener("visibilitychange", alVerse);
    return () => {
      clearTimeout(reloj);
      document.removeEventListener("visibilitychange", alVerse);
    };
  }, [espera, leido, leer]);
}
