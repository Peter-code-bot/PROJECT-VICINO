import { CreditCard } from "lucide-react";
import { formatRelativeTime } from "@vicino/shared";

/**
 * Un aviso que escribe la base cuando el pago de una venta cambia (B6). El texto
 * es el del mensaje: solo la base puede poner ese `message_type`, asi que nadie
 * puede hacer pasar el suyo por un aviso. No hay nada que responder ni que
 * reportar.
 */
export function AvisoDePago({ texto, creadoAt }: { texto: string; creadoAt: string | null }) {
  return (
    <div className="mx-auto flex max-w-sm flex-col items-center gap-1 rounded-2xl bg-card-2 px-3 py-2 text-center text-xs text-fg-muted">
      <p className="inline-flex items-center gap-1.5 font-medium text-fg">
        <CreditCard size={14} aria-hidden className="shrink-0" />
        <span>{texto}</span>
      </p>
      {creadoAt && <span suppressHydrationWarning className="text-[10px]">{formatRelativeTime(creadoAt)}</span>}
    </div>
  );
}
