import { toast } from "sonner";

/**
 * Lo que pasó con algo que se mandó desde el chat y se cerró antes de que contestaran. Dura más que otros avisos porque
 * llega cuando ya se está en otra cosa, y sale arriba de la caja de escribir para no taparla.
 */
export function avisarTarde(texto: string): void {
  toast.error(texto, { duration: 8_000, style: { marginBottom: "calc(3rem + env(safe-area-inset-bottom))" } });
}
