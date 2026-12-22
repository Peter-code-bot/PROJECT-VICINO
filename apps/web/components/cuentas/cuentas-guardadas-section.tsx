"use client";

import { useRef } from "react";
import { UserAvatar } from "@/components/ui/user-avatar";
import { nombreVisible } from "@/lib/cuentas/cambio";
import { useCuentas } from "@/lib/cuentas/use-cuentas";
import { useQuitarCuenta } from "./use-quitar-cuenta";

/** La gestión local vive en Configuración, separada del selector frecuente. */
export function CuentasGuardadasSection({ userId }: { userId: string }) {
  const cuentas = useCuentas();
  const tituloRef = useRef<HTMLHeadingElement>(null);
  const { pendiente, pedir, dialogo } = useQuitarCuenta({
    aparato: "teléfono",
    activa: userId,
    enfocarSinFila: () => tituloRef.current?.focus(),
  });

  return (
    <section id="cuentas-guardadas" aria-labelledby="cuentas-guardadas-titulo" className="scroll-mt-24 space-y-2">
      <h2 id="cuentas-guardadas-titulo" ref={tituloRef} tabIndex={-1}
        className="px-1 text-xs font-semibold uppercase tracking-wider text-[color:var(--fg-dim)]">
        Cuentas guardadas en este teléfono
      </h2>
      <p className="px-1 text-xs text-[color:var(--fg-muted)]">Quitar una cuenta de aquí no elimina su perfil ni sus publicaciones.</p>
      <ul aria-label="Gestionar cuentas guardadas" className="overflow-hidden rounded-2xl bg-[color:var(--sidebar-bg)]">
        {cuentas.map((cuenta) => (
          <li key={cuenta.userId} className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 border-b border-border/15 px-4 py-3 last:border-b-0">
            <UserAvatar src={cuenta.foto} name={nombreVisible(cuenta)} size="md" />
            <div className="min-w-0">
              <p className="truncate font-display text-sm font-semibold text-foreground">{nombreVisible(cuenta)}</p>
              <p className="truncate text-xs text-muted-foreground">{cuenta.email}</p>
              {cuenta.userId === userId && <p className="text-xs font-medium text-[color:var(--brand)]">Cuenta activa</p>}
            </div>
            {cuenta.userId !== userId && (
              <button type="button" disabled={pendiente} aria-label={`Quitar ${nombreVisible(cuenta)} de este teléfono`}
                className="col-start-2 mt-1 inline-flex min-h-12 items-center justify-self-start rounded-lg px-3 text-sm font-medium text-[color:var(--danger)] hover:bg-muted disabled:opacity-60"
                onClick={(event) => pedir(cuenta, event.currentTarget)}>
                Quitar de este teléfono
              </button>
            )}
          </li>
        ))}
        {cuentas.length === 0 && <li className="px-4 py-3 text-sm text-muted-foreground">No hay cuentas guardadas en este teléfono.</li>}
      </ul>
      {dialogo}
    </section>
  );
}
