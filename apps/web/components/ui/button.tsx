"use client";

import { forwardRef, type ButtonHTMLAttributes } from "react";
import { cn } from "@/lib/utils";

type Variant = "primary" | "secondary" | "ghost" | "danger";
type Size = "sm" | "md" | "lg" | "icon";

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  loading?: boolean;
}

const variants: Record<Variant, string> = {
  primary:
    "bg-brand text-white shadow-[var(--shadow-glow)] hover:bg-brand-hi active:scale-[0.98]",
  secondary:
    "bg-card-2 text-fg shadow-[inset_0_0_0_1px_var(--border)] hover:shadow-[inset_0_0_0_1px_var(--brand-tint-strong)]",
  ghost:
    "bg-transparent text-fg-muted hover:bg-brand-tint hover:text-brand-texto",
  danger:
    "bg-danger text-white hover:opacity-90 active:scale-[0.98]",
};

const sizes: Record<Size, string> = {
  sm: "h-9 px-3 text-xs rounded-lg",
  md: "h-10 px-4 text-sm rounded-lg",
  lg: "h-12 px-6 text-base rounded-xl",
  icon: "h-10 w-10 rounded-lg",
};

const base =
  "inline-flex items-center justify-center gap-2 font-semibold transition-all duration-150 disabled:opacity-60 disabled:cursor-not-allowed";

/**
 * Las clases de Button para una variante y un tamano, hover incluido. Para lo
 * que tiene que verse como un boton sin serlo, como un Link: asi no copia las
 * clases a mano ni pierde el hover.
 *
 * Solo se puede llamar desde componentes de cliente: este archivo es
 * "use client", y desde un Server Component lanzaria al renderizar. El primer
 * Server Component que la necesite deberia mover `base`, `variants`, `sizes` y
 * `clasesDeBoton` a un modulo sin la directiva.
 */
export function clasesDeBoton(variant: Variant = "primary", size: Size = "md"): string {
  return cn(base, variants[variant], sizes[size]);
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = "primary", size = "md", loading, children, disabled, ...props }, ref) => (
    <button
      ref={ref}
      disabled={disabled || loading}
      className={cn(clasesDeBoton(variant, size), className)}
      {...props}
    >
      {loading ? <span className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" /> : null}
      {children}
    </button>
  ),
);
Button.displayName = "Button";
