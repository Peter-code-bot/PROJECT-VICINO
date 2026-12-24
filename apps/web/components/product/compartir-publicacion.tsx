"use client";

import { Share2 } from "lucide-react";
import { toast } from "sonner";
import { compartirEnlace } from "@/lib/navigation/compartir-enlace";

/** «Compartir» de la ficha en computadora; en el teléfono está en las opciones de la foto. */
export function CompartirPublicacion({ titulo }: { titulo: string }) {
  async function compartir() {
    const resultado = await compartirEnlace({ title: titulo, url: window.location.origin + window.location.pathname });
    if (resultado === "copiado") toast.success("Enlace copiado");
    if (resultado === "fallo") toast.error("No se pudo copiar el enlace");
  }

  return (
    <button
      type="button"
      onClick={() => void compartir()}
      aria-label="Compartir"
      title="Compartir"
      className="inline-flex h-11 w-11 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
    >
      <Share2 size={18} aria-hidden="true" />
    </button>
  );
}
