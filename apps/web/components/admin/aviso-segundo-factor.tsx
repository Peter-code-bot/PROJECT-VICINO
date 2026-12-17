import Link from "next/link";
import { ShieldCheck } from "lucide-react";

/**
 * Enlace a la pantalla del segundo factor, debajo del aviso de aal1 del panel
 * de métricas («Verifica tu sesión con un segundo factor…»).
 *
 * Vive fuera de components/metricas/behavior-panel.tsx a propósito: ese
 * componente lo cambia también otra rama (métricas de comportamiento), y así
 * los dos cambios no se pisan. app/admin/estadisticas/page.tsx lo pinta solo cuando el
 * panel está en `requiere_verificacion`.
 */
export function AvisoSegundoFactor() {
  return (
    <Link
      href="/admin/segundo-factor"
      className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-brand-tint px-4 text-sm font-semibold text-fg shadow-[inset_0_0_0_1px_var(--brand-tint-strong)] hover:bg-brand-tint-strong"
    >
      <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
      Verificar con segundo factor
    </Link>
  );
}
