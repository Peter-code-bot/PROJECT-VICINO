"use client";

import { useEffect, useState, type ComponentProps } from "react";
import { Button } from "./button";

/** El segundo toque de un doble toque llega antes de esto. */
const SIN_LEER_MS = 500;

/**
 * El boton que confirma una pregunta. Suele salir justo donde estaba el que la abrio: sin esta
 * espera, el segundo toque de un doble toque confirma algo que nadie leyo. Va dentro del
 * dialogo, que lo monta cada vez que se abre.
 */
export function BotonDeConfirmar({ disabled, variant = "danger", ...props }: ComponentProps<typeof Button>) {
  const [leida, setLeida] = useState(false);

  useEffect(() => {
    const reloj = setTimeout(() => setLeida(true), SIN_LEER_MS);
    return () => clearTimeout(reloj);
  }, []);

  return <Button {...props} type="button" variant={variant} disabled={disabled || !leida} />;
}
