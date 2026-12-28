"use client";

import { useEffect } from "react";

/**
 * Va con lo que se enseña mientras llega una pantalla: su esqueleto o «Abriendo…». Next busca el «#» de la dirección en
 * cuanto cambia de pantalla: si entonces solo está eso, no lo encuentra y ya no lo busca. Al irse, ya llegó, y se va ahí.
 */
export function IrAlPunto(): null {
  useEffect(() => {
    const punto = window.location.hash.slice(1);
    return () => { document.getElementById(punto)?.scrollIntoView({ behavior: "instant" }); };
  }, []);
  return null;
}
