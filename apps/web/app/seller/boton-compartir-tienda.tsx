"use client";

import { Share2 } from "lucide-react";
import { toast } from "sonner";
import { compartirEnlace } from "@/lib/navigation/compartir-enlace";

export function BotonCompartirTienda({ url }: { url: string }) {
  async function compartir() {
    const resultado = await compartirEnlace({ title: "Mi tienda en VICINO", url });
    if (resultado === "copiado") toast.success("Enlace de tu tienda copiado");
    if (resultado === "fallo") toast.error("No pudimos copiar el enlace de tu tienda.");
  }

  return (
    <button
      type="button"
      onClick={compartir}
      className="inline-flex min-h-11 items-center justify-center gap-2 rounded-[var(--r-pill)] px-4 text-sm font-semibold text-[color:var(--fg)] shadow-[inset_0_0_0_1px_var(--border)] transition-opacity hover:opacity-80"
    >
      <Share2 className="h-4 w-4" aria-hidden="true" />
      Compartir tienda
    </button>
  );
}
