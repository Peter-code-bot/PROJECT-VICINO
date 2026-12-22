import { reportarError } from "@/lib/observability/reportar";
import { createClient } from "@/lib/supabase/client";
import { leerResenas, type CursorDeResena, type LadoDeResena } from "./resenas";

/** La accion que pide `useInfiniteCursor` para seguir la lista de un lado. */
export function cargarMasResenas(persona: string, lado: LadoDeResena) {
  return async ({ cursor, limit }: { cursor: CursorDeResena | null; limit: number }) => {
    try {
      const { resenas, siguiente } = await leerResenas(createClient(), { persona, lado, cursor, limite: limit });
      return { items: resenas, nextCursor: siguiente };
    } catch (error) {
      reportarError(error, { tags: { action: "cargarMasResenas" } });
      return { items: [], nextCursor: cursor, error: "No pudimos cargar más reseñas. Intenta de nuevo." };
    }
  };
}
