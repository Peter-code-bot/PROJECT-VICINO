"use client";

/**
 * Los filtros de la bandeja unificada: «Todas» y uno por cuenta, con sus no
 * leidos (design.md, «La interfaz a 375 px»).
 *
 * Son botones con aria-pressed de 36 px de alto. El ::after los estira 4 px
 * arriba y abajo hasta 44 px de area de toque, dentro del py-1 del carril:
 * el carril desliza en horizontal y recorta lo que salga de su caja. El gesto
 * de pagina no se dispara sobre ellos (lib/navigation/gestures.ts).
 */
import { Button } from "@/components/ui/button";
import type { FiltroBandeja } from "@/lib/chat/bandeja";
import { etiquetaNoLeidos } from "@/lib/chat/textos-de-cuenta";
import { cn } from "@/lib/utils";

export interface OpcionDeFiltro {
  filtro: FiltroBandeja;
  nombre: string;
  noLeidos: number;
}

interface FiltrosCuentasProps {
  opciones: readonly OpcionDeFiltro[];
  elegido: FiltroBandeja;
  alElegir(filtro: FiltroBandeja): void;
}

export function FiltrosCuentas({ opciones, elegido, alElegir }: FiltrosCuentasProps) {
  return (
    <div role="group" aria-label="Filtrar por cuenta" className="scrollbar-hide -mx-4 mb-4 flex gap-2 overflow-x-auto px-4 py-1">
      {opciones.map(({ filtro, nombre, noLeidos }) => {
        const elegida = filtro === elegido;
        return (
          <Button
            key={filtro}
            type="button"
            size="sm"
            variant="secondary"
            aria-pressed={elegida}
            aria-label={`${nombre}, ${etiquetaNoLeidos(noLeidos)}`}
            onClick={() => alElegir(filtro)}
            className={cn(
              "relative shrink-0 rounded-pill after:absolute after:inset-x-0 after:-inset-y-1 after:content-['']",
              elegida && "bg-[color:var(--fg)] text-[color:var(--bg)] shadow-none",
            )}
          >
            <span className="max-w-[10rem] truncate">{nombre}</span>
            {noLeidos > 0 && <span className="tabular-nums">{noLeidos > 99 ? "99+" : noLeidos}</span>}
          </Button>
        );
      })}
    </div>
  );
}
