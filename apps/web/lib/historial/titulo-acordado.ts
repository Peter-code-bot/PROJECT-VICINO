import type { Json } from "@/types/database.types";

/**
 * El titulo con que se cerro la venta, guardado en ella (terms_snapshot). Es lo
 * que le queda a quien compro cuando la publicacion ya no esta a la vista. Las
 * ventas de antes de guardarlo no lo tienen.
 */
export function tituloAcordado(condiciones: Json | null | undefined): string | null {
  if (typeof condiciones !== "object" || condiciones === null || Array.isArray(condiciones)) return null;
  const titulo = condiciones.title;
  return typeof titulo === "string" && titulo.trim() ? titulo : null;
}
