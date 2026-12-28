"use client";

import { useRef } from "react";
import { toast } from "sonner";
import { ImagePlus, Trash2 } from "lucide-react";
import { MAX_BYTES_POR_IMAGEN } from "@/lib/comunidades/foto-grande";

/** Lo que muestra el campo: la foto recien elegida, la que ya tiene el evento o nada. */
export type VistaFotoEvento =
  | { tipo: "nueva"; url: string }
  /** url null: el evento tiene foto pero no se pudo firmar para verla. */
  | { tipo: "actual"; url: string | null }
  | { tipo: "ninguna" };

interface EventoFotoCampoProps {
  vista: VistaFotoEvento;
  deshabilitado: boolean;
  onElegir: (file: File) => void;
  onQuitar: () => void;
}

const CLASE_BOTON =
  "inline-flex h-11 items-center gap-1.5 rounded-full bg-[color:var(--card-2)] px-3.5 text-[13px] font-semibold text-[color:var(--fg)] shadow-[inset_0_0_0_1px_var(--border)] transition-shadow hover:shadow-[inset_0_0_0_1px_var(--brand-hi)] disabled:opacity-50";

/** Por que un archivo no sirve como foto del evento; null si sirve. */
function motivoDeRechazo(file: File): string | null {
  if (!file.type.startsWith("image/")) return "Ese archivo no es una imagen. Elige una foto.";
  if (file.size > MAX_BYTES_POR_IMAGEN) return "La foto debe pesar 150 MB o menos.";
  return null;
}

/**
 * La foto del evento, una sola. Aqui solo se elige: la sube el formulario al
 * guardar, despues de validar lo demas, para no gastar una subida en un
 * evento que la base va a rechazar por otra cosa.
 */
export function EventoFotoCampo({ vista, deshabilitado, onElegir, onQuitar }: EventoFotoCampoProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const hayFoto = vista.tipo !== "ninguna";

  return (
    <div className="space-y-2">
      <p className="text-xs font-semibold text-[color:var(--fg-muted)]">Foto (opcional)</p>
      {vista.tipo !== "ninguna" &&
        (vista.url ? (
          // <img> y no next/image: un object URL local o una URL firmada de un
          // bucket privado, que el optimizador del servidor no puede pedir.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={vista.url}
            alt="Foto del evento"
            className="aspect-[2/1] w-full rounded-xl bg-[color:var(--card-2)] object-cover"
          />
        ) : (
          <p className="flex aspect-[2/1] w-full items-center justify-center rounded-xl bg-[color:var(--card-2)] px-4 text-center text-xs text-[color:var(--fg-muted)]">
            La foto actual no se pudo mostrar. Se queda si no la cambias.
          </p>
        ))}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={deshabilitado}
          className={CLASE_BOTON}
        >
          <ImagePlus className="h-4 w-4" aria-hidden="true" />
          {hayFoto ? "Cambiar foto" : "Elegir foto"}
        </button>
        {hayFoto && (
          <button type="button" onClick={onQuitar} disabled={deshabilitado} className={CLASE_BOTON}>
            <Trash2 className="h-4 w-4" aria-hidden="true" />
            Quitar foto
          </button>
        )}
      </div>
      {/* El boton de arriba es el control accesible; este input solo abre el selector. */}
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        tabIndex={-1}
        aria-hidden="true"
        className="sr-only"
        onChange={(e) => {
          const file = e.target.files?.[0];
          // Se limpia siempre: sin esto, volver a elegir el mismo archivo no
          // dispara onChange.
          e.target.value = "";
          if (!file) return;
          const motivo = motivoDeRechazo(file);
          if (motivo) {
            toast.error(motivo);
            return;
          }
          onElegir(file);
        }}
      />
    </div>
  );
}
