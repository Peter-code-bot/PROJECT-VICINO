"use client";

import { useState, useRef, useEffect } from "react";
import { createPortal } from "react-dom";
import { MoreVertical, Flag, UserX, Loader2, Share2 } from "lucide-react";
import { toast } from "sonner";
import { REPORT_TARGET_LABELS, type ReportTargetType } from "@vicino/shared";
import { ConfirmacionCuenta } from "@/components/cuentas/confirmacion-cuenta";
import { ReportModal } from "./report-modal";
import { useBlockUser } from "@/lib/moderation/use-block-user";

/** Lo que sigue a «Reportar» en el menu. */
const PALABRA_DEL_MENU: Record<ReportTargetType, string> = {
  ...REPORT_TARGET_LABELS,
  listing: "esta publicación",
};

const MARGEN_DEL_MENU = 8;

/** El menu se abre hacia la izquierda de su boton: con el boton cerca de esa orilla, se recorre lo que falte para leerse entero. */
function dentroDeLaPantalla(menu: HTMLElement | null) {
  if (!menu) return;
  // Una lista que se desliza tambien corta lo que se le sale.
  let orilla = 0;
  for (let caja = menu.parentElement; caja && caja !== document.body; caja = caja.parentElement) {
    if (getComputedStyle(caja).overflowX !== "visible") orilla = Math.max(orilla, caja.getBoundingClientRect().left);
  }
  const falta = orilla + MARGEN_DEL_MENU - menu.getBoundingClientRect().left;
  if (falta > 0) menu.style.transform = `translateX(${falta}px)`;
}

/**
 * Junto a un mensaje el boton mide 26 px y se toca en 44: crece hacia arriba y a la derecha, donde no hay nada, para no
 * tapar el mensaje de al lado ni el de abajo.
 */
const ZONA_JUNTO_AL_MENSAJE =
  "relative after:absolute after:-top-3.5 after:-right-3.5 after:-bottom-1 after:-left-1 after:content-['']";

interface ReportMenuButtonProps {
  targetType: ReportTargetType;
  targetId: string;
  targetLabel?: string;
  /** Si true, no se renderiza nada (oculta el botón en contenido propio). */
  hidden?: boolean;
  /** Para target_type='user': habilita "Bloquear usuario". */
  blockableUserId?: string;
  /** Callback opcional al bloquear. Útil para refrescar el feed. */
  onBlocked?: () => void;
  /** Tamaño del icono. Default 18. */
  iconSize?: number;
  /** Clase adicional para el botón disparador. */
  className?: string;
  /** Aria-label custom (default "Más opciones"). */
  ariaLabel?: string;
  compartirPerfil?: { titulo: string; url: string };
  ocultarModeracion?: boolean;
}

export function ReportMenuButton({
  targetType,
  targetId,
  targetLabel,
  hidden = false,
  blockableUserId,
  onBlocked,
  iconSize = 18,
  className = "",
  ariaLabel = "Más opciones",
  compartirPerfil,
  ocultarModeracion = false,
}: ReportMenuButtonProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  /** Con la ventana abierta, dónde se pinta. */
  const [ventanaEn, setVentanaEn] = useState<Element | null>(null);
  const [confirmingBlock, setConfirmingBlock] = useState(false);
  const [blocking, setBlocking] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const blockUser = useBlockUser();

  // Cerrar menú al click fuera o tecla Escape
  useEffect(() => {
    if (!menuOpen) return;
    function handleClickOutside(e: MouseEvent) {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    }
    function handleEscape(e: KeyboardEvent) {
      if (e.key === "Escape") setMenuOpen(false);
    }
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [menuOpen]);

  if (hidden) return null;

  const targetWord = PALABRA_DEL_MENU[targetType];
  const canBlock = !ocultarModeracion && targetType === "user" && Boolean(blockableUserId);

  function openReportModal() {
    // La opción se va con el menú, y la ventana regresa el foco a donde estaba al abrirse: que sea este botón. En iPhone
    // un toque no da el foco; ahí no se mueve, para no pintarle un recuadro a quien usa el dedo.
    if (wrapperRef.current?.matches(":focus-within")) triggerRef.current?.focus();
    setMenuOpen(false);
    // En body: la tienda entra con una animación que deja `transform`, y la barra de una solicitud lleva
    // `backdrop-filter`. Dentro de ellas `fixed` se mide contra la página o contra la barra, no contra la pantalla, y
    // la ventana quedaba fuera de la vista. Desde un diálogo se queda en él, que no deja tocar nada de afuera.
    setVentanaEn(wrapperRef.current?.closest('[role="dialog"]') ?? document.body);
  }

  function askToBlock() {
    setMenuOpen(false);
    setConfirmingBlock(true);
  }

  async function handleBlock() {
    if (!blockableUserId || blocking) return;
    setBlocking(true);
    const ok = await blockUser(blockableUserId);
    setBlocking(false);
    setConfirmingBlock(false);
    if (ok && onBlocked) onBlocked();
  }

  async function handleShare() {
    if (!compartirPerfil) return;
    setMenuOpen(false);
    const { titulo, url } = compartirPerfil;
    if (typeof navigator.share === "function") {
      try {
        await navigator.share({ title: titulo, url });
        return;
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Enlace del perfil copiado");
    } catch {
      toast.error("No pudimos copiar el enlace del perfil.");
    }
  }

  return (
    <>
      <div ref={wrapperRef} className="relative inline-block">
        <button
          ref={triggerRef}
          type="button"
          onClick={() => setMenuOpen((o) => !o)}
          aria-label={ariaLabel}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          className={`p-1.5 rounded-full text-muted-foreground hover:bg-muted hover:text-foreground transition-colors ${targetType === "message" ? ZONA_JUNTO_AL_MENSAJE : ""} ${className}`}
          disabled={blocking}
        >
          {blocking ? (
            <Loader2 size={iconSize} className="animate-spin" aria-hidden="true" />
          ) : (
            <MoreVertical size={iconSize} aria-hidden="true" />
          )}
        </button>

        {menuOpen && (
          <div
            ref={dentroDeLaPantalla}
            role="menu"
            className="absolute right-0 top-full mt-1 z-50 min-w-[180px] rounded-xl bg-[color:var(--bg-elev-2)] shadow-xl overflow-hidden p-1"
          >
            {compartirPerfil && (
              <button
                type="button"
                role="menuitem"
                onClick={handleShare}
                className="flex min-h-10 w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm text-foreground transition-colors hover:bg-muted"
              >
                <Share2 size={14} aria-hidden="true" />
                Compartir perfil
              </button>
            )}

            {!ocultarModeracion && (
              <button
                type="button"
                role="menuitem"
                onClick={openReportModal}
                className="w-full flex items-center gap-2 px-3 py-2 text-sm text-foreground rounded-lg hover:bg-muted text-left transition-colors"
              >
                <Flag size={14} aria-hidden="true" />
                Reportar {targetWord}
              </button>
            )}

            {canBlock && (
              <button
                type="button"
                role="menuitem"
                onClick={askToBlock}
                className="w-full flex items-center gap-2 px-3 py-2 text-sm text-red-600 dark:text-red-400 rounded-lg hover:bg-red-500/10 text-left transition-colors"
              >
                <UserX size={14} aria-hidden="true" />
                Bloquear usuario
              </button>
            )}
          </div>
        )}
      </div>

      {!ocultarModeracion && ventanaEn && createPortal(
        <ReportModal
          open
          onClose={() => setVentanaEn(null)}
          targetType={targetType}
          targetId={targetId}
          targetLabel={targetLabel}
        />,
        ventanaEn,
      )}

      {canBlock && (
        <ConfirmacionCuenta
          open={confirmingBlock}
          onClose={() => setConfirmingBlock(false)}
          titulo={`¿Bloquear a ${targetLabel ?? "esta persona"}?`}
          descripcion="No podrán escribirse, y ninguno verá el perfil ni las publicaciones del otro. Si tienen una venta por confirmar, podrás cancelarla en su chat. Puedes deshacer el bloqueo en Configuración, «Personas bloqueadas»."
          confirmar="Bloquear"
          botones="lg"
          pendiente={blocking}
          onConfirmar={handleBlock}
          restaurarFoco={() => triggerRef.current?.focus()}
        />
      )}
    </>
  );
}
