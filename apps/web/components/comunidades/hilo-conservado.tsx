"use client";

import { Fragment, useState, type ReactNode } from "react";

/**
 * El hilo se queda con los comentarios que trajo al abrirse. Si no venían y llegan al reintentar, empieza de nuevo; los
 * que ya se vieron, y lo que se está escribiendo, siguen ahí aunque una lectura posterior falle.
 */
export function HiloConservado({ fallo, children }: { fallo: boolean; children: ReactNode }) {
  const [llegaron, setLlegaron] = useState(!fallo);
  if (!llegaron && !fallo) setLlegaron(true);
  return <Fragment key={llegaron ? "hilo" : "sin comentarios"}>{children}</Fragment>;
}
