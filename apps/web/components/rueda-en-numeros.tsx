"use client";

import { useEffect } from "react";

/** La rueda del ratón sobre el número que se está escribiendo lo cambia sin que nadie lo note: suelta el campo y baja la página. */
export function RuedaEnNumeros(): null {
  useEffect(() => {
    const soltar = ({ target }: WheelEvent) => {
      if (target instanceof HTMLInputElement && target.type === "number" && target === document.activeElement) target.blur();
    };
    document.addEventListener("wheel", soltar, { capture: true, passive: true });
    return () => document.removeEventListener("wheel", soltar, { capture: true });
  }, []);
  return null;
}
