import { formatPrice } from "@vicino/shared";
import { textoDeUnidad } from "@/lib/precio/unidad-del-precio";
import { cn } from "@/lib/utils";

interface PriceDisplayProps {
  amount: number | string | null | undefined;
  size?: "sm" | "md" | "lg";
  className?: string;
  /** Texto a mostrar cuando no hay precio (ej. "Consultar"). Sin esto el
   *  componente no pinta nada. */
  fallback?: string;
  /** Por qué se cobra (products_services.unidad_precio). Sin ella, el precio se lee solo. */
  unidad?: string | null;
  /** «$6,000/mes» en vez de «$6,000 por mes», donde hay poco espacio. */
  corta?: boolean;
}

export function PriceDisplay({ amount, size = "md", className, fallback, unidad, corta = false }: PriceDisplayProps) {
  const formatted = formatPrice(amount);
  if (formatted === null && fallback === undefined) return null;
  const text = formatted ?? fallback;
  const porQue = formatted === null ? "" : textoDeUnidad(unidad, corta ? "corta" : "entera");
  return (
    <span
      className={cn(
        "font-heading font-bold tabular-nums",
        size === "sm" && "text-sm",
        size === "md" && "text-base",
        size === "lg" && "text-xl",
        className
      )}
    >
      {porQue ? <>{text}<span className={cn("text-[0.75em] font-semibold", corta && "inline-block")}>{porQue}</span></> : text}
    </span>
  );
}
