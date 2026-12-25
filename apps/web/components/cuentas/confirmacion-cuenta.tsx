"use client";

import { useRef, type ReactNode } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { BotonDeConfirmar } from "@/components/ui/boton-de-confirmar";

/** Confirmación deliberada: foco inicial en Cancelar, Escape y retorno del foco. */
export function ConfirmacionCuenta({ open, onClose, titulo, descripcion, confirmar, cancelar = "Cancelar", botones = "md", pendiente, onConfirmar, children, restaurarFoco }: {
  open: boolean;
  onClose: () => void;
  titulo: string;
  descripcion: string;
  confirmar: string;
  /** Lo que dice el botón de echarse para atrás, si «Cancelar» se confunde con lo que se confirma. */
  cancelar?: string;
  botones?: "md" | "lg";
  pendiente: boolean;
  onConfirmar: () => void;
  children?: ReactNode;
  restaurarFoco: () => void;
}) {
  const cancelarRef = useRef<HTMLButtonElement>(null);
  return (
    <Dialog open={open} onOpenChange={(abierto) => { if (!abierto && !pendiente) onClose(); }}>
      <DialogContent className="max-h-[calc(100dvh-2rem-env(safe-area-inset-top)-env(safe-area-inset-bottom))] w-[calc(100%_-_2rem)] max-w-sm overflow-y-auto" showClose={!pendiente}
        onEscapeKeyDown={(event) => { if (pendiente) event.preventDefault(); }}
        onInteractOutside={(event) => { if (pendiente) event.preventDefault(); }}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          cancelarRef.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restaurarFoco();
        }}>
        <DialogHeader>
          <DialogTitle className="pr-6 [overflow-wrap:anywhere]">{titulo}</DialogTitle>
          <DialogDescription>{descripcion}</DialogDescription>
        </DialogHeader>
        {children}
        <DialogFooter>
          <Button ref={cancelarRef} type="button" variant="secondary" size={botones} disabled={pendiente} onClick={onClose}>{cancelar}</Button>
          <BotonDeConfirmar size={botones} loading={pendiente} onClick={onConfirmar}>{confirmar}</BotonDeConfirmar>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
