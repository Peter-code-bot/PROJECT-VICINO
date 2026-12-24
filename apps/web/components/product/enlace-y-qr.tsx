"use client";

import { useEffect, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { Copy, Download, ExternalLink, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { EnlaceExterno } from "@/components/comunidades/enlace-externo";
import { CANALES, enlaceDeCanal, type Canal } from "@/lib/publicaciones/enlace-de-canal";
import { cn } from "@/lib/utils";
import { BottomSheet } from "./bottom-sheet";

const CLASE_BOTON =
  "inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-full bg-[color:var(--card-2)] px-4 text-sm font-semibold text-[color:var(--fg)] shadow-[inset_0_0_0_1px_var(--border)]";

interface EnlaceYQrProps {
  open: boolean;
  onClose: () => void;
  estatus: string;
  /** La de la publicación. Sin ella, la página abierta: en la ficha es la misma. */
  ruta?: string;
}

/** Para quien vende: el enlace de su publicación y su QR, según dónde los va a poner. */
export function EnlaceYQr({ open, onClose, estatus, ruta = window.location.pathname }: EnlaceYQrProps) {
  const [canal, setCanal] = useState<Canal>("instagram");
  const [qr, setQr] = useState<{ enlace: string; imagen: string | null } | null>(null);
  const enlace = enlaceDeCanal(ruta, canal);

  useEffect(() => {
    if (!open) return;
    let vigente = true;
    // La librería se baja al abrir la hoja, no con la ficha.
    import("qrcode")
      .then(({ default: QRCode }) => QRCode.toDataURL(enlace, { margin: 2, width: 720, errorCorrectionLevel: "M" }))
      .then((imagen) => { if (vigente) setQr({ enlace, imagen }); })
      .catch(() => { if (vigente) setQr({ enlace, imagen: null }); });
    return () => { vigente = false; };
  }, [enlace, open]);

  async function copiar() {
    try {
      await navigator.clipboard.writeText(enlace);
      toast.success("Enlace copiado");
    } catch {
      toast.error("No se pudo copiar el enlace. Mantén presionada la dirección para copiarla.");
    }
  }

  // Al cambiar de canal, el dibujo del canal anterior no se queda como si fuera el nuevo.
  const alDia = qr?.enlace === enlace ? qr : null;

  return (
    <BottomSheet open={open} onClose={onClose} title="Enlace y QR" className="md:mx-auto md:max-w-lg">
      <div className="space-y-4">
        {estatus !== "disponible" && (
          <p className="text-sm text-[color:var(--fg-muted)]">
            Mientras tu publicación no esté disponible, quien abra este enlace no la va a ver.
          </p>
        )}
        <div role="group" aria-label="¿Dónde lo vas a poner?" className="space-y-2">
          <p aria-hidden="true" className="text-sm font-semibold text-[color:var(--fg)]">¿Dónde lo vas a poner?</p>
          <div className="flex flex-wrap gap-2">
            {CANALES.map(({ id, nombre }) => (
              <button
                key={id}
                type="button"
                aria-pressed={id === canal}
                onClick={() => setCanal(id)}
                className={cn(
                  "min-h-11 rounded-full border px-4 text-sm font-medium",
                  id === canal
                    ? "border-transparent bg-primary text-primary-foreground"
                    : "border-border text-foreground hover:bg-muted",
                )}
              >
                {nombre}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-1.5">
          <p className="select-all break-all rounded-xl bg-[color:var(--card-2)] px-3 py-2.5 text-xs text-[color:var(--fg)]">{enlace}</p>
          <p className="text-xs text-[color:var(--fg-muted)]">Para verla hay que entrar a VICINO.</p>
        </div>

        <div className="flex min-h-56 items-center justify-center" aria-live="polite">
          {alDia?.imagen ? (
            // eslint-disable-next-line @next/next/no-img-element -- data URL generada aquí
            <img src={alDia.imagen} alt="Código QR de tu publicación" className="h-56 w-56 rounded-xl bg-white" />
          ) : alDia ? (
            <p className="text-sm text-[color:var(--fg-muted)]">No se pudo generar el código QR. El enlace sí funciona.</p>
          ) : (
            <Loader2 role="status" aria-label="Generando código QR" className="h-5 w-5 animate-spin text-[color:var(--fg-muted)]" />
          )}
        </div>

        <div className="flex gap-2">
          <button type="button" onClick={() => void copiar()} className={CLASE_BOTON}>
            <Copy className="h-4 w-4" aria-hidden="true" />
            Copiar enlace
          </button>
          {/* La app no puede bajar una imagen hecha en la página: la abre del servidor, en el navegador. */}
          {Capacitor.isNativePlatform() ? (
            <EnlaceExterno href={new URL(`${ruta}/qr?canal=${canal}`, window.location.origin).href} className={CLASE_BOTON}>
              <ExternalLink className="h-4 w-4" aria-hidden="true" />
              Abrir QR
            </EnlaceExterno>
          ) : alDia?.imagen ? (
            <a href={alDia.imagen} download={`qr-vicino-${canal}.png`} className={CLASE_BOTON}>
              <Download className="h-4 w-4" aria-hidden="true" />
              Descargar QR
            </a>
          ) : null}
        </div>
      </div>
    </BottomSheet>
  );
}
