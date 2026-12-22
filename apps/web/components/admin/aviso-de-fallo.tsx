import type { ReactNode } from "react";

/**
 * Va donde iria la lista cuando no se pudo leer. Una cola que fallo no esta
 * vacia: si dijera «sin pendientes», un reporte se quedaria sin atender.
 */
export function AvisoDeFallo({ children }: { children: ReactNode }) {
  return (
    <div role="alert" className="flex-1 flex flex-col items-center justify-center text-center py-12 space-y-2">
      <p className="text-4xl">⚠️</p>
      <p className="font-medium">{children}</p>
      <p className="text-xs text-muted-foreground">Ya quedó registrado. Recarga la página en un momento.</p>
    </div>
  );
}
