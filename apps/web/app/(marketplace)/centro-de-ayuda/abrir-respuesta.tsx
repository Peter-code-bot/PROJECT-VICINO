"use client";

import { useEffect } from "react";

/** Abre la pregunta que nombra la dirección, al llegar y al seguir otro enlace: el navegador baja hasta ella, pero la deja plegada. */
export function AbrirRespuesta() {
  useEffect(() => {
    const abrir = () => {
      const pregunta = document.getElementById(window.location.hash.slice(1))?.closest("details");
      if (pregunta) pregunta.open = true;
    };
    // El enlace a la pregunta en la que ya está no cambia la dirección: si la cerró a mano, se quedaba cerrada.
    const alTocar = (evento: MouseEvent) => {
      if ((evento.target as Element).closest?.("a")?.hash === window.location.hash) abrir();
    };
    abrir();
    window.addEventListener("hashchange", abrir);
    window.addEventListener("click", alTocar);
    return () => {
      window.removeEventListener("hashchange", abrir);
      window.removeEventListener("click", alTocar);
    };
  }, []);
  return null;
}
