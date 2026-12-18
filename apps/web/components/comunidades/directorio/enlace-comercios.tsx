import Link from "next/link";
import { ChevronRight, Store } from "lucide-react";

/**
 * Entrada al directorio de comercios desde la pagina de la comunidad. Solo
 * se pinta para miembros de una comunidad viva: el directorio no se lee desde
 * fuera (comercios_de_comunidad responde 42501). No lee nada de la base, asi
 * que no puede tumbar la pagina.
 */
export function EnlaceComercios({ communityId }: { communityId: string }) {
  return (
    <div className="mb-3 px-4">
      <Link
        href={`/comunidades/${encodeURIComponent(communityId)}/comercios`}
        className="flex min-h-11 items-center gap-3 rounded-2xl bg-[color:var(--card-2)] px-3 py-2.5 shadow-[inset_0_0_0_1px_var(--border)] transition-shadow hover:shadow-[inset_0_0_0_1px_var(--brand-hi)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--fg)]"
      >
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[color:var(--brand-tint)] text-[color:var(--brand-hi)]">
          <Store className="h-4 w-4" aria-hidden="true" />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="font-heading text-sm font-semibold text-[color:var(--fg)]">Comercios</span>
          <span className="truncate text-xs text-[color:var(--fg-muted)]">Las tiendas de quienes forman la comunidad</span>
        </span>
        <ChevronRight className="h-4 w-4 shrink-0 text-[color:var(--fg-muted)]" aria-hidden="true" />
      </Link>
    </div>
  );
}
