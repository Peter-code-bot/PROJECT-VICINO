import { CreditCard } from "lucide-react";
import { formatRelativeTime } from "@vicino/shared";

/**
 * Los avisos que escribe la base al apartar y al cobrar (B6). El texto sale de
 * aqui y no del mensaje: asi siempre dice lo mismo que el resto de la pantalla,
 * con acentos, y no hay nada que responder ni que reportar.
 */
const TEXTOS: Readonly<Record<"pago_apartado" | "pago_cobrado", string>> = {
  pago_apartado: "Pago al recibir: el banco apartó el monto. Se cobra cuando el comprador da su código.",
  pago_cobrado: "Pago al recibir: cobrado.",
};

export function AvisoDePago({ tipo, creadoAt }: { tipo: "pago_apartado" | "pago_cobrado"; creadoAt: string | null }) {
  return (
    <div className="mx-auto flex max-w-sm flex-col items-center gap-1 rounded-2xl bg-card-2 px-3 py-2 text-center text-xs text-fg-muted">
      <p className="inline-flex items-center gap-1.5 font-medium text-fg">
        <CreditCard size={14} aria-hidden className="shrink-0" />
        <span>{TEXTOS[tipo]}</span>
      </p>
      {creadoAt && <span suppressHydrationWarning className="text-[10px]">{formatRelativeTime(creadoAt)}</span>}
    </div>
  );
}
