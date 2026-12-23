import { conTope } from "@/lib/auth/con-tope";
import { createClient } from "@/lib/supabase/client";

const TOPE_MS = 6_000;

/**
 * Si un envio que se quedo sin respuesta si se guardo. Se busca por el id que le puso el telefono.
 * «no» puede ser «todavia no»: el servidor sigue guardando aunque la app se haya cerrado. Por eso quien lo
 * vuelve a mandar usa el mismo id.
 * null: no se pudo saber.
 */
export async function quedoPublicada(id: string): Promise<"si" | "eliminada" | "no" | null> {
  try {
    const { data, error } = await conTope(
      Promise.resolve(createClient().from("products_services").select("estatus").eq("id", id).maybeSingle()),
      TOPE_MS,
    );
    if (error) return null;
    if (!data) return "no";
    return data.estatus === "eliminado" ? "eliminada" : "si";
  } catch {
    return null;
  }
}
