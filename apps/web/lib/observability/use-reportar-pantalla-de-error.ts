import { useEffect } from "react";
import { esFalloDeRed } from "@/lib/net/fallo-de-red";
import { reportarError } from "@/lib/observability/reportar";

/**
 * Reporta lo que cambió la página por su pantalla de error: React ya lo atrapó y, sin esto,
 * solo queda en la consola del teléfono. Lo que trae `digest` falló en el servidor, que ya lo
 * reportó con su causa (instrumentation.ts); un corte de red no es una falla de la app.
 */
export function useReportarPantallaDeError(error: unknown): void {
  useEffect(() => {
    if ((error as { digest?: string } | null)?.digest || esFalloDeRed(error)) return;
    reportarError(error, { tags: { action: "pantallaDeError" } });
  }, [error]);
}
