import Link from "next/link";
import { ChevronDown } from "lucide-react";
import { TRUST_POINTS } from "@vicino/shared";

const FILAS = [
  ["Completas una venta", TRUST_POINTS.saleCompletedSeller],
  ["Tu comprador te da 5 estrellas", TRUST_POINTS.review5Stars],
  ["Tu comprador te da 4 estrellas", TRUST_POINTS.review4Stars],
  ["Tu comprador te da 3 estrellas", TRUST_POINTS.review3Stars],
  ["Tu comprador te da 1 estrella", TRUST_POINTS.review1Star],
  ["Calificas a tu comprador", TRUST_POINTS.leaveReview],
  ["Verificas tu identidad", TRUST_POINTS.verifyINE],
  ["Cancelas una venta por confirmar", TRUST_POINTS.cancelSaleSeller],
] as const;

/** Los puntos son los que suma la base (check_sale_completion, update_user_rating_on_review y las de verificación). */
export function ComoGanoPuntos({ verificada }: { verificada: boolean }) {
  return (
    <details className="group text-sm text-[color:var(--fg-muted)]">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1.5 font-semibold text-[color:var(--fg)] [&::-webkit-details-marker]:hidden">
        ¿Cómo gano puntos?
        <ChevronDown aria-hidden="true" className="size-4 shrink-0 group-open:rotate-180" />
      </summary>
      <ul className="space-y-1.5 pb-1">
        {FILAS.map(([cuando, puntos]) => (
          <li key={cuando} className="flex justify-between gap-4">
            <span>{cuando}</span>
            <span className="shrink-0 font-semibold tabular-nums text-[color:var(--fg)]">{puntos > 0 ? `+${puntos}` : `−${-puntos}`}</span>
          </li>
        ))}
      </ul>
      {!verificada && (
        <Link href="/seller/verificacion" className="inline-flex min-h-11 items-center font-semibold text-[color:var(--fg)] underline">
          Verificar mi identidad
        </Link>
      )}
    </details>
  );
}
