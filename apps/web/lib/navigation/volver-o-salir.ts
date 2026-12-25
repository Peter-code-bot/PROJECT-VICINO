"use client";
import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { tomarLlegada } from "@/lib/auth/llegada";
import { leerRetornoHome } from "@/lib/auth/retorno-home";

/** Si a estas alturas la pantalla no cambió, detrás no había nada. */
const ESPERA_MS = 800;
/** Si detrás hay otra página que se pide de nuevo, avisa al empezar: con mala señal tarda más que la espera. */
const YA_REGRESA = ["popstate", "beforeunload", "pagehide"] as const;

let regresando = false;

/**
 * «Volver», que siempre saca de la pantalla: a la anterior o, si detrás no hay nada o solo
 * queda el camino de entrar, al inicio. `history.length` no basta para saberlo: también
 * cuenta las páginas de adelante.
 */
export function useVolverOSalir(): () => void {
  const router = useRouter();
  // Se toma al abrir, no al tocar: si regresa más tarde por otro lado, «Volver» es el de siempre.
  const recienLlegada = useRef(false);
  useEffect(() => {
    if (tomarLlegada()) recienLlegada.current = true;
  }, []);

  return () => {
    if (regresando) return;
    const salir = () => router.push(leerRetornoHome());
    if (recienLlegada.current || window.history.length <= 1) return salir();

    regresando = true;
    const terminar = () => {
      regresando = false;
      clearTimeout(plazo);
      for (const evento of YA_REGRESA) window.removeEventListener(evento, terminar);
    };
    const plazo = setTimeout(() => {
      terminar();
      salir();
    }, ESPERA_MS);
    for (const evento of YA_REGRESA) window.addEventListener(evento, terminar);
    router.back();
  };
}
