"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { Link2, Lock, X } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import styles from "./publication-options-sheet.module.css";

export interface PublicationOption {
  label: string;
  icon: ReactNode;
  onSelect?: () => void;
  disabled?: boolean;
  destructive?: boolean;
  /** Los otros diálogos se abren después de devolver el foco al disparador. */
  afterClose?: boolean;
  opensShare?: boolean;
}

interface Props {
  trigger: ReactElement;
  options: PublicationOption[];
  share?: { pathname: string; private?: boolean };
}

export function PublicationOptionsSheet({ trigger, options, share }: Props) {
  const [open, setOpen] = useState(false);
  const [sharing, setSharing] = useState(false);
  const pending = useRef<(() => void) | null>(null);
  const copyRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (sharing && open) copyRef.current?.focus();
  }, [sharing, open]);

  async function copyLink() {
    if (!share) return;
    try {
      await navigator.clipboard.writeText(new URL(share.pathname, window.location.origin).href);
      toast.success("Enlace copiado");
      setOpen(false);
    } catch {
      toast.error("No se pudo copiar el enlace");
    }
  }

  const optionClass = "flex min-h-12 w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-semibold hover:bg-card-2 disabled:opacity-50 [&_svg]:size-5 [&_svg]:shrink-0";
  return (
    <Dialog.Root open={open} onOpenChange={(next) => {
      if (next) setSharing(false);
      setOpen(next);
    }}>
      <Dialog.Trigger asChild>{trigger}</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className={cn(styles.overlay, "fixed inset-0 z-50 bg-[#1A1A2E]/32")} />
        <Dialog.Content
          aria-describedby={undefined}
          data-modal-open="true"
          className={cn(styles.panel, "fixed inset-x-0 bottom-0 z-50 mx-auto max-h-[85dvh] w-full max-w-lg overflow-y-auto rounded-t-[22px] bg-card px-[18px] pt-2.5 pb-[calc(24px+env(safe-area-inset-bottom))] text-fg shadow-[0_-8px_24px_rgba(26,26,46,.12)]")}
          onCloseAutoFocus={() => {
            const action = pending.current;
            pending.current = null;
            if (action) queueMicrotask(action);
          }}
        >
          <div aria-hidden="true" className="mx-auto mb-1.5 h-1 w-[38px] rounded-full bg-[#D1D5DB] dark:bg-fg-muted/50" />
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <Dialog.Title className="font-display text-lg font-bold">
              {sharing ? "Compartir publicación" : "Opciones de publicación"}
            </Dialog.Title>
            <Dialog.Close className="grid size-11 shrink-0 place-items-center rounded-full text-fg-muted hover:bg-card-2" aria-label="Cerrar">
              <X size={20} aria-hidden="true" />
            </Dialog.Close>
          </div>
          {sharing && share ? (
            <>
              {share.private && <p className="mb-3 flex items-center gap-2 text-sm leading-relaxed text-fg-muted"><Lock size={16} className="shrink-0 text-brand-texto" aria-hidden="true" />Solo los integrantes pueden abrir esta publicación privada.</p>}
              <button ref={copyRef} type="button" className={optionClass} onClick={() => void copyLink()}><Link2 aria-hidden="true" />Copiar enlace</button>
            </>
          ) : options.map((option) => (
            <button
              key={option.label}
              type="button"
              disabled={option.disabled}
              className={cn(optionClass, option.destructive && "text-red-600 hover:bg-red-500/10 dark:text-red-400")}
              onClick={() => {
                if (share && option.opensShare) {
                  setSharing(true);
                  return;
                }
                if (option.afterClose) pending.current = option.onSelect ?? null;
                else option.onSelect?.();
                setOpen(false);
              }}
            >
              {option.icon}{option.label}
            </button>
          ))}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
