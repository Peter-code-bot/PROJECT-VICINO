"use client";

import { useEffect } from "react";

/** Abre la pregunta que nombra la dirección, al llegar y al seguir otro enlace: el navegador baja hasta ella, pero la deja plegada. */
export function AbrirRespuesta() {
  useEffect(() => {
    const abrir = () => {
      const pregunta = document.getElementById(window.location.hash.slice(1))?.closest("details");
      if (pregunta) pregunta.open = true;
    };
    abrir();
    window.addEventListener("hashchange", abrir);
    return () => window.removeEventListener("hashchange", abrir);
  }, []);
  return null;
}
