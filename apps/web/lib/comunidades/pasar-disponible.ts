import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";

/** Ya contestó una vez: no se vuelve a preguntar. */
let comprobado = false;

/**
 * Si la base ya sabe pasar una comunidad a otra persona. La web puede salir antes que 20261229001500, y sin ella no se
 * enseña un botón que no sirve. Se pregunta con buscar_comunidades, que llega en la misma migración y solo lee.
 */
export async function sePuedePasar(supabase: SupabaseClient<Database>): Promise<boolean> {
  if (comprobado) return true;
  const { error } = await supabase.rpc("buscar_comunidades", { p_texto: "vecinos", result_limit: 1 });
  comprobado = !error;
  // Otro fallo no dice que falte: si de verdad falta, lo dirá la acción.
  return error?.code !== "PGRST202";
}
