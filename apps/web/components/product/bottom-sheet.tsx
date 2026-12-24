"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";
import { useBodyScrollLock } from "@/hooks/use-body-scroll-lock";

type Side = "bottom" | "right";

interface BottomSheetProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  side?: Side;
  ariaLabel?: string;
  children: ReactNode;
  className?: string;
  /**
   * Siempre mas de 50: BottomNav lleva z-50 y va despues del contenido, asi que con la misma capa la barra tapa los
   * botones de abajo de la hoja.
   */
  zIndex?: number;
}

const PANEL_BY_SIDE: Record<Side, string> = {
  bottom:
    "left-0 right-0 bottom-0 max-h-[85vh] rounded-t-[var(--r-lg)] border-t border-border",
  right:
    "right-0 top-0 bottom-0 w-[min(480px,92vw)] border-l border-border pt-[env(safe-area-inset-top)]",
};

const ENTER_BY_SIDE: Record<Side, { hidden: string; visible: string }> = {
  bottom: {
    hidden: "translate-y-full",
    visible: "translate-y-0",
  },
  right: {
    hidden: "translate-x-full",
    visible: "translate-x-0",
  },
};

const ENFOCABLES =
  'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex="0"]';

/** Lo que puede quedar encima de la hoja: otra hoja, un dialogo o un menu. */
const CAPAS = '[role="dialog"], [role="alertdialog"], [role="menu"], [data-modal-open="true"]';

export function BottomSheet({
  open,
  onClose,
  title,
  side = "bottom",
  ariaLabel,
  children,
  className,
  zIndex = 60,
}: BottomSheetProps) {
  const [mounted, setMounted] = useState(open);
  const [entered, setEntered] = useState(false);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const cuerpoRef = useRef<HTMLDivElement>(null);

  useBodyScrollLock(mounted);

  useEffect(() => {
    if (open) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- maquina de estados de entrada y salida: montar y animar son dos pasos
      setMounted(true);
      const raf = requestAnimationFrame(() => setEntered(true));
      return () => cancelAnimationFrame(raf);
    }
    setEntered(false);
    const timeout = setTimeout(() => setMounted(false), 220);
    return () => clearTimeout(timeout);
  }, [open]);

  // El foco va al boton de cerrar al montar y VUELVE a quien abrio la hoja al
  // desmontar (si sigue en el DOM). Sin la vuelta, tras Escape el foco caia a
  // body y el siguiente Tab empezaba desde el principio del documento, por
  // detras del overlay que quedara abierto (el cajon de cuenta, por ejemplo).
  // Depende solo de `mounted`: con `onClose` aqui, cada render de quien
  // pasara un callback nuevo volvia a enfocar el boton de cerrar.
  useEffect(() => {
    if (!mounted) return;
    const previo = document.activeElement;
    closeButtonRef.current?.focus();
    return () => {
      if (previo instanceof HTMLElement && previo.isConnected) previo.focus();
    };
  }, [mounted]);

  // Tab da la vuelta dentro de la hoja. Las capas que ya estaban al montarla van
  // debajo; si aparece otra, va encima y lleva su propio foco.
  useEffect(() => {
    if (!mounted) return;
    const debajo = new Set(document.querySelectorAll(CAPAS));
    function handleTab(e: KeyboardEvent) {
      const panel = panelRef.current;
      if (e.key !== "Tab" || e.defaultPrevented || !panel) return;
      if (Array.from(document.querySelectorAll(CAPAS)).some((capa) => !debajo.has(capa))) return;
      const enfocables = Array.from(panel.querySelectorAll<HTMLElement>(ENFOCABLES)).filter(
        (elemento) => elemento.getClientRects().length > 0,
      );
      // Una lista larga sin botones tambien recibe el foco: es lo que deja recorrerla con las flechas.
      const cuerpo = cuerpoRef.current;
      if (enfocables.length === 1 && cuerpo && cuerpo.scrollHeight > cuerpo.clientHeight) {
        e.preventDefault();
        (document.activeElement === cuerpo ? enfocables[0] : cuerpo)?.focus();
        return;
      }
      const orilla = e.shiftKey ? enfocables[0] : enfocables.at(-1);
      const vuelta = e.shiftKey ? enfocables.at(-1) : enfocables[0];
      if (document.activeElement !== orilla && panel.contains(document.activeElement)) return;
      e.preventDefault();
      vuelta?.focus();
    }
    document.addEventListener("keydown", handleTab);
    return () => document.removeEventListener("keydown", handleTab);
  }, [mounted]);

  useEffect(() => {
    if (!mounted) return;
    function handleEscape(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("keydown", handleEscape);
    };
  }, [mounted, onClose]);

  if (!mounted) return null;

  const enter = ENTER_BY_SIDE[side];

  return (
    <div className="fixed inset-0" style={{ zIndex }} data-modal-open="true">
      <button
        type="button"
        aria-label="Cerrar"
        tabIndex={-1}
        onClick={onClose}
        className={cn(
          "absolute inset-0 cursor-default bg-black/60 transition-opacity duration-200",
          entered ? "opacity-100" : "opacity-0",
        )}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel ?? title ?? "Hoja modal"}
        className={cn(
          "absolute flex flex-col bg-background shadow-[var(--shadow-lg)] transition-transform duration-200 ease-out",
          PANEL_BY_SIDE[side],
          entered ? enter.visible : enter.hidden,
          className,
        )}
      >
        <div className="flex items-center gap-3 border-b border-border px-4 py-3">
          <h2 className="min-w-0 flex-1 break-words font-display text-base font-semibold text-fg">
            {title ?? ""}
          </h2>
          {/* Se ve de 32 px y se toca en 44: lo que crece no se pinta y cabe en el hueco de alrededor. */}
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            aria-label="Cerrar"
            className="relative inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-fg-muted after:absolute after:-inset-1.5 after:content-[''] hover:bg-card-2"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div
          ref={cuerpoRef}
          className={cn(
            "flex-1 overflow-y-auto px-4 py-4",
            side === "bottom" && "pb-[calc(env(safe-area-inset-bottom)_+_1.5rem)]",
          )}
        >
          {children}
        </div>
      </div>
    </div>
  );
}
