"use client";

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { BotonDeConfirmar } from "@/components/ui/boton-de-confirmar";
import { Button } from "@/components/ui/button";

interface ConfirmarDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  titulo: string;
  /** Texto exacto del aviso; se pinta tal cual, sin recortar. */
  cuerpo: string;
  confirmar: string;
  cancelar?: string;
  peligroso?: boolean;
  pendiente?: boolean;
  onConfirmar: () => void;
}

/**
 * Confirmacion modal reutilizada para borrar publicaciones (copy exacto de la
 * decision 11) y salir de una comunidad. Eliminarla tiene su propio dialogo
 * (admin/eliminar-comunidad.tsx), porque pide escribir el nombre. Va sobre el Dialog de
 * Radix que ya usa la app, con el foco atrapado y Escape para cerrar.
 */
export function ConfirmarDialog({
  open,
  onOpenChange,
  titulo,
  cuerpo,
  confirmar,
  cancelar = "Cancelar",
  peligroso = false,
  pendiente = false,
  onConfirmar,
}: ConfirmarDialogProps) {
  return (
    <Dialog open={open} onOpenChange={(v) => (!pendiente ? onOpenChange(v) : undefined)}>
      {/* El tope, solo en el telefono: ver join-button.tsx. */}
      <DialogContent className="max-w-sm max-sm:max-h-[calc(100dvh-2rem-env(safe-area-inset-top)-env(safe-area-inset-bottom))] max-sm:overflow-y-auto" showClose={!pendiente}>
        <DialogHeader className="min-w-0">
          <DialogTitle className="break-words font-heading text-lg font-bold">{titulo}</DialogTitle>
          <DialogDescription className="text-sm leading-relaxed text-[color:var(--fg-muted)]">
            {cuerpo}
          </DialogDescription>
        </DialogHeader>
        <div className="mt-2 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button
            type="button"
            variant="secondary"
            onClick={() => onOpenChange(false)}
            disabled={pendiente}
          >
            {cancelar}
          </Button>
          <BotonDeConfirmar variant={peligroso ? "danger" : "primary"} onClick={onConfirmar} loading={pendiente}>
            {confirmar}
          </BotonDeConfirmar>
        </div>
      </DialogContent>
    </Dialog>
  );
}
