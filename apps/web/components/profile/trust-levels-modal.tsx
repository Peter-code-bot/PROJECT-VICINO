"use client";

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { TRUST_LEVELS, type TrustLevel } from "@vicino/shared";
import { Shield, Check, Star, Crown, Calendar, Zap } from "lucide-react";
import { SelloVerificado } from "@/components/shared/sello-verificado";
import type { Confianza } from "@/lib/perfil/confianza";
import { cn } from "@/lib/utils";

/** El nombre y los puntos de cada nivel salen de TRUST_LEVELS; aquí va lo que solo se usa en esta ventana. */
interface TrustLevelInfo {
  key: TrustLevel;
  description: string;
  renderIcon: () => React.ReactNode;
}

const TRUST_LEVELS_DETAILS: TrustLevelInfo[] = [
  {
    key: "nuevo",
    description: "Perfil recién creado",
    renderIcon: () => (
      <div className="w-12 h-12 flex items-center justify-center shrink-0">
        <Shield className="w-7 h-7 text-neutral-500 dark:text-neutral-400 stroke-[1.8]" />
      </div>
    ),
  },
  {
    key: "verificado",
    description: "Ya completó ventas en VICINO",
    renderIcon: () => (
      <div className="w-12 h-12 rounded-full bg-[#B4530A]/15 dark:bg-[#B4530A]/30 flex items-center justify-center shrink-0">
        <Zap className="w-6 h-6 text-[#B4530A] dark:text-[#F0A35E] fill-current" />
      </div>
    ),
  },
  {
    key: "confiable",
    description: "Buena actividad y reseñas",
    renderIcon: () => (
      <div className="w-12 h-12 rounded-full bg-[#2E8773]/15 dark:bg-[#2E8773]/25 flex items-center justify-center shrink-0">
        <Check className="w-6 h-6 text-[#2E8773] stroke-[2.5]" />
      </div>
    ),
  },
  {
    key: "estrella",
    description: "Vendedor destacado en la comunidad",
    renderIcon: () => (
      <div className="w-12 h-12 rounded-full bg-[#3D7FC9]/15 dark:bg-[#3D7FC9]/25 flex items-center justify-center shrink-0">
        <Star className="w-6 h-6 text-[#3D7FC9] fill-current" />
      </div>
    ),
  },
  {
    key: "elite",
    description: "Mayor nivel de confianza",
    renderIcon: () => (
      <div className="w-12 h-12 rounded-full bg-gradient-to-br from-[#F5DCA0] to-[#C99A3C] flex items-center justify-center shrink-0">
        <Crown className="w-6 h-6 text-[#3A2A06] fill-current" />
      </div>
    ),
  },
];

interface TrustLevelsModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  confianza: Confianza;
  trustPoints?: number | null;
  displayName?: string | null;
  createdAt?: string | null;
}

export function TrustLevelsModal({
  open,
  onOpenChange,
  confianza: { verificada, nivel },
  trustPoints,
  displayName,
  createdAt,
}: TrustLevelsModalProps) {
  const points = trustPoints ?? 0;

  const nextLevelObj = Object.values(TRUST_LEVELS).find((l) => l.minPoints > points);
  const currentMin = TRUST_LEVELS[nivel].minPoints;
  const nextMin = nextLevelObj ? nextLevelObj.minPoints : points;
  const progressPercent = nextLevelObj
    ? Math.min(100, Math.max(0, ((points - currentMin) / (nextMin - currentMin)) * 100))
    : 100;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[420px] max-h-[calc(100dvh-2rem-env(safe-area-inset-top)-env(safe-area-inset-bottom))] overflow-y-auto rounded-[28px] p-6 shadow-2xl border border-border">
        <DialogHeader className="pb-1">
          <DialogTitle className="font-heading font-extrabold text-xl text-foreground leading-tight">
            Niveles de confianza
          </DialogTitle>
          {displayName && (
            <p className="text-xs text-muted-foreground font-medium mt-0.5">
              {displayName}
            </p>
          )}
        </DialogHeader>

        <div className="flex flex-col gap-2.5 my-2">
          {TRUST_LEVELS_DETAILS.map((level) => {
            const isCurrent = level.key === nivel;

            return (
              <div
                key={level.key}
                className={cn(
                  "flex items-center gap-3.5 p-3 rounded-2xl transition-colors",
                  isCurrent
                    ? "bg-black/[0.03] dark:bg-white/[0.05] ring-1 ring-[color:var(--brand)]/30 shadow-sm"
                    : "opacity-85 hover:opacity-100"
                )}
              >
                {level.renderIcon()}
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-heading font-bold text-base text-foreground leading-tight">
                      {TRUST_LEVELS[level.key].label}
                    </h3>
                    {isCurrent && (
                      <span className="text-[10px] font-bold uppercase tracking-wider bg-[color:var(--brand)]/15 text-brand-texto px-2 py-0.5 rounded-full">
                        Nivel actual
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground truncate mt-0.5">
                    {level.description}
                  </p>
                </div>
              </div>
            );
          })}
        </div>

        {/* User Progress Footer */}
        <div className="mt-1 pt-3.5 border-t border-border/70 space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-foreground">
              {points} pts acumulados
            </span>
            {nextLevelObj ? (
              <span className="text-muted-foreground text-[11px]">
                Faltan{" "}
                <span className="font-semibold text-foreground">
                  {nextLevelObj.minPoints - points} pts
                </span>{" "}
                para {nextLevelObj.label}
              </span>
            ) : (
              <span className="font-medium text-[#C99A3C] text-[11px]">
                Nivel máximo alcanzado
              </span>
            )}
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-black/5 dark:bg-white/10">
            <div
              className="h-full rounded-full bg-[color:var(--trust-emerald)] transition-all duration-500"
              style={{ width: `${Math.max(5, progressPercent)}%` }}
            />
          </div>

          {/* La identidad no es un nivel: no se gana con puntos ni depende de ellos. */}
          <div className="pt-1.5">
            <p className="mb-1.5 text-xs font-semibold text-muted-foreground">Aparte de los niveles</p>
            <div
              className={cn(
                "flex items-center gap-3.5 rounded-2xl p-3",
                verificada
                  ? "bg-black/[0.03] shadow-sm ring-1 ring-[#7A4FCC]/40 dark:bg-white/[0.05]"
                  : "opacity-85",
              )}
            >
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[#7A4FCC]/25 dark:bg-[#7A4FCC]/35">
                <SelloVerificado className="h-7 w-7" nombre={null} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="font-heading text-base font-bold leading-tight text-foreground">Verificado</h3>
                  {verificada && (
                    <span className="rounded-full bg-[#7A4FCC]/15 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-foreground dark:bg-[#7A4FCC]/35">
                      Identidad aprobada
                    </span>
                  )}
                </div>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {verificada
                    ? "El equipo de VICINO revisó su identificación y la aprobó."
                    : "Lo lleva quien mostró su identificación y el equipo de VICINO la aprobó."}
                </p>
              </div>
            </div>
          </div>

          {createdAt && (
            <div className="flex items-center justify-center gap-1.5 pt-1 text-xs text-muted-foreground">
              <Calendar className="w-3.5 h-3.5" />
              <span>
                Miembro desde {new Date(createdAt).toLocaleDateString("es-MX", { month: "long", year: "numeric" })}
              </span>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}