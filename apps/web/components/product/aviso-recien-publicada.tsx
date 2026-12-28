"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Share2 } from "lucide-react";
import { toast } from "sonner";
import { BajarLaApp } from "@/components/shared/bajar-la-app";
import { clasesDeBoton } from "@/components/ui/button";
import { compartirEnlace } from "@/lib/navigation/compartir-enlace";
import { BottomSheet } from "./bottom-sheet";

interface AvisoRecienPublicadaProps {
  titulo: string;
  /** Si los demás la ven: disponible y sin ocultar. */
  seVe: boolean;
  /** Está en revisión: se dice que compartirla viene después. */
  enRevision?: boolean;
}

/**
 * Lo primero que ve quien acaba de publicar. Lo abre `nueva=1`, que pone el alta, también cuando
 * su reintento termina en updateProductFull; la edición llega con `from=publication` a secas.
 */
export function AvisoRecienPublicada({ titulo, seVe, enRevision }: AvisoRecienPublicadaProps) {
  const recienPublicada = useSearchParams().get("nueva") === "1";
  const [abierto, setAbierto] = useState(false);

  useEffect(() => {
    if (!recienPublicada) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- la marca se gasta al leerla: abrir y quitarla van juntos
    setAbierto(true);
    // Sin la marca, ni recargar ni volver atrás lo repiten.
    const url = new URL(window.location.href);
    url.searchParams.delete("nueva");
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
  }, [recienPublicada]);

  async function compartir() {
    const resultado = await compartirEnlace({ title: titulo, url: window.location.origin + window.location.pathname });
    if (resultado === "copiado") toast.success("Enlace copiado");
    if (resultado === "fallo") toast.error("No se pudo copiar el enlace");
  }

  if (!abierto) return null;

  // En body: dentro de la ficha, la barra de abajo le quedaba encima.
  return createPortal(
    <BottomSheet
      open
      onClose={() => setAbierto(false)}
      title={seVe ? "Tu publicación ya está en VICINO" : "Tu publicación no está visible"}
      className="md:mx-auto md:max-w-lg"
    >
      <div className="flex flex-col gap-3">
        {seVe ? (
          <button type="button" onClick={() => void compartir()} className={clasesDeBoton("primary", "lg")}>
            <Share2 className="h-4 w-4" aria-hidden="true" />
            Compartir
          </button>
        ) : (
          <p className="text-sm text-[color:var(--fg-muted)]">Por ahora solo tú la ves.{enRevision && " Podrás compartirla cuando se publique."}</p>
        )}
        <Link href="/vender?from=/perfil" className={clasesDeBoton("secondary", "lg")}>
          Publicar otra
        </Link>
        <BajarLaApp texto="Con la app te suena el teléfono cuando alguien te escribe." className="pt-1 text-center [&>div]:justify-center" />
      </div>
    </BottomSheet>,
    document.body,
  );
}
