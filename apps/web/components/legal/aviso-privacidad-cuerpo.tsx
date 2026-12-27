"use client";

import { lazy, Suspense } from "react";
import { TEXTOS_LEGALES } from "@vicino/shared";
import { cargarTextoLegal } from "./cargar-texto";

/** Los textos del Aviso, cada uno en su trozo: son unos 30 KB y solo se baja el que se abre. */
const TEXTOS = TEXTOS_LEGALES.aviso.map((texto) => ({
  ...texto,
  Texto: lazy(async () => ({ default: await cargarTextoLegal("aviso", texto.version) })),
}));

/**
 * El texto del Aviso de Privacidad fuera de su página, en la versión que se está aceptando.
 *
 * Sale del MISMO archivo que pinta /privacidad. Con una copia, el dia que cambie una
 * clausula una se queda vieja, la persona acepta un documento distinto del publicado y el
 * consentimiento se registra con la version del otro.
 */
export function AvisoPrivacidadCuerpo({ version }: { version: string }) {
  const elegido = TEXTOS.find((texto) => texto.version === version);
  if (!elegido) return null;
  const { Texto, actualizado } = elegido;
  return (
    <Suspense
      fallback={
        <p className="px-4 py-10 text-center text-sm text-[color:var(--fg-dim)]">
          Cargando el Aviso de Privacidad…
        </p>
      }
    >
      <Texto version={version} actualizado={actualizado} />
    </Suspense>
  );
}
