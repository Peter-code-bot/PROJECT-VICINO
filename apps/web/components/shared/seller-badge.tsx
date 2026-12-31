import { cn } from "@/lib/utils";
import { TRUST_LEVELS, type TrustLevel } from "@vicino/shared";
import { Shield, Check, Star, Crown, Zap } from "lucide-react";

/** `relleno`: el dibujo va macizo, para que en chico se reconozca por su forma. */
const BADGE_CONFIG: Record<TrustLevel, { classes: string; icon: React.ElementType; relleno?: boolean }> = {
  nuevo: {
    classes: "bg-transparent shadow-[inset_0_0_0_1px_rgba(160,164,161,0.4)] text-fg-muted",
    icon: Shield,
  },
  // El nivel «Activo» (ver leerConfianza): ni el morado ni la palomita, que son del sello de identidad.
  verificado: {
    classes: "bg-[#B4530A] text-white",
    icon: Zap,
    relleno: true,
  },
  confiable: {
    classes: "bg-[#2E8773] text-white",
    icon: Check,
  },
  estrella: {
    classes: "bg-[#3D7FC9] text-white",
    icon: Star,
    relleno: true,
  },
  elite: {
    classes: "bg-gradient-to-br from-[#F5DCA0] to-[#C99A3C] text-[#3A2A06]",
    icon: Crown,
    relleno: true,
  },
};

interface SellerBadgeProps {
  level: TrustLevel;
  showLabel?: boolean;
  size?: "sm" | "md";
  className?: string;
}

/** El nivel que una cuenta ha ganado con actividad. La identidad va aparte, en SelloVerificado. */
export function SellerBadge({
  level,
  showLabel = true,
  size = "sm",
  className,
}: SellerBadgeProps) {
  const config = BADGE_CONFIG[level];
  const Icon = config.icon;
  const iconSize = size === "md" ? "h-3 w-3" : "h-2.5 w-2.5";

  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 px-1.5 py-0.5 rounded font-heading font-bold text-[8px] tracking-[1.2px] uppercase",
        config.classes,
        className
      )}
    >
      <Icon className={cn(iconSize, "shrink-0", config.relleno && "fill-current")} />
      {showLabel ? TRUST_LEVELS[level].label : <span className="sr-only">{`Nivel: ${TRUST_LEVELS[level].label}`}</span>}
    </span>
  );
}
