"use client";

import { pideActualizar } from "@/lib/avisar-error";

/** Va junto a un error pintado en la pantalla. Solo sale si ese error pide recargar. */
export function BotonActualizar({ mensaje }: { mensaje: string }) {
  if (!pideActualizar(mensaje)) return null;
  return (
    <button
      type="button"
      onClick={() => window.location.reload()}
      className="min-h-12 w-full rounded-xl border border-primary px-4 py-3 text-sm font-semibold text-brand-texto"
    >
      Actualizar
    </button>
  );
}
