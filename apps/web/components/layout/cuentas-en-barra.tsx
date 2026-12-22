"use client";

import { useState } from "react";
import { createPortal } from "react-dom";
import { Users } from "lucide-react";
import { HojaCuentas } from "@/components/cuentas/hoja-cuentas";

/**
 * «Cuentas» en la barra lateral: la misma hoja que abre el menú del teléfono, a la derecha.
 *
 * Va en un portal porque la barra es `sticky`: dentro de ella quedaría por debajo del contenido.
 */
export function CuentasEnBarra({ userId }: { userId: string }) {
  // `null` hasta el primer toque: en el servidor no hay `document`. Cerrada sigue montada
  // para que se vea salir.
  const [abierta, setAbierta] = useState<boolean | null>(null);
  const cerrar = () => setAbierta(false);

  return (
    <>
      <button
        type="button"
        onClick={() => setAbierta(true)}
        aria-haspopup="dialog"
        aria-expanded={abierta === true}
        className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium text-[color:var(--fg)] transition-colors hover:bg-[color:var(--bg-elev-2)]"
      >
        <Users className="h-5 w-5" aria-hidden="true" />
        Cuentas
      </button>
      {abierta !== null &&
        createPortal(
          <HojaCuentas open={abierta} side="right" userId={userId} onClose={cerrar} onNavegar={cerrar} />,
          document.body,
        )}
    </>
  );
}
