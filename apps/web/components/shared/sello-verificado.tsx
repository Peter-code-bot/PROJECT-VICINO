import { cn } from "@/lib/utils";

interface SelloVerificadoProps {
  className?: string;
  /** Cómo se anuncia. `null` cuando al lado ya se lee «Verificado». */
  nombre?: string | null;
}

/**
 * El sello morado de «Verificado»: el equipo revisó la identificación de esta
 * cuenta y la aprobó. Es solo para `profiles.is_verified`; los niveles que se
 * ganan con actividad llevan SellerBadge.
 */
export function SelloVerificado({ className, nombre = "Verificado" }: SelloVerificadoProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cn("h-4 w-4 shrink-0", className)}
      {...(nombre ? { role: "img", "aria-label": nombre } : { "aria-hidden": true })}
    >
      <path
        d="M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z"
        fill="#7A4FCC"
        stroke="#7A4FCC"
      />
      <path d="m9 12 2 2 4-4" stroke="#FFFFFF" strokeWidth="2.2" />
    </svg>
  );
}
