import type { ReactNode } from "react";
import Link from "next/link";
import { ShieldCheck } from "lucide-react";
import type { VueltaAlPanel } from "@/lib/admin/segundo-factor";

interface AvisoSegundoFactorProps {
  /** La página a la que se vuelve ya verificado; si falta, las métricas de producto. */
  volver?: VueltaAlPanel;
  /** Para qué se pide, donde la página no lo dice ya. */
  children?: ReactNode;
}

/**
 * Enlace a la pantalla del segundo factor. Lo pintan, solo si a la sesión le
 * falta y se exige, las páginas con esas acciones y app/admin/estadisticas/page.tsx,
 * debajo del aviso de aal1 del panel de métricas («Verifica tu sesión con un
 * segundo factor…»).
 *
 * Vive fuera de components/metricas/behavior-panel.tsx a propósito: ese
 * componente lo cambia también otra rama (métricas de comportamiento), y así
 * los dos cambios no se pisan.
 */
export function AvisoSegundoFactor({ volver, children }: AvisoSegundoFactorProps) {
  const enlace = (
    <Link
      href={volver ? `/admin/segundo-factor?volver=${volver}` : "/admin/segundo-factor"}
      className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-brand-tint px-4 text-sm font-semibold text-fg shadow-[inset_0_0_0_1px_var(--brand-tint-strong)] hover:bg-brand-tint-strong"
    >
      <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
      Verificar con segundo factor
    </Link>
  );
  if (!children) return enlace;

  return (
    <div className="space-y-3 rounded-xl bg-card-2 p-4 shadow-[inset_0_0_0_1px_var(--border)]">
      <p className="text-sm text-foreground">{children}</p>
      {enlace}
    </div>
  );
}
