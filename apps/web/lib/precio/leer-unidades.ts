import * as Sentry from "@sentry/nextjs";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";

type Cliente = Pick<SupabaseClient<Database>, "rpc">;
type Unidades = ReadonlyMap<string, string>;
const NINGUNA: Unidades = new Map();

function avisar(error: unknown) {
  Sentry.captureException(error, { level: "warning", tags: { action: "unidades_de_precio" } });
}

/** null si no se pudo saber. Nunca lanza. */
async function pedir(supabase: Cliente, ids: string[]): Promise<Unidades | null> {
  try {
    const { data, error } = await supabase.rpc("unidades_de_precio", { p_ids: ids });
    if (!error) return new Map((data ?? []).map((fila) => [fila.id, fila.unidad_precio]));
    // PGRST202: la base todavía no tiene la función.
    if (error.code !== "PGRST202") avisar(error);
  } catch (error) {
    avisar(error);
  }
  return null;
}

/**
 * Por qué se cobra cada una de esas publicaciones, en una sola petición por página. Va aparte y después de la lista:
 * las funciones que arman las listas devuelven columnas fijas, y así una base que todavía no la tiene no tira ninguna.
 * Si no se pueden leer, los precios salen solos.
 */
export async function leerUnidadesDePrecio(supabase: Cliente, ids: ReadonlyArray<string | null | undefined>): Promise<Unidades> {
  const unicos = [...new Set(ids)].filter((id): id is string => Boolean(id));
  return (unicos.length > 0 && (await pedir(supabase, unicos))) || NINGUNA;
}

/** La de una sola: null si no tiene, undefined si no se pudo saber. */
export async function leerUnidadDePrecio(supabase: Cliente, id: string): Promise<string | null | undefined> {
  const unidades = await pedir(supabase, [id]);
  return unidades ? unidades.get(id) ?? null : undefined;
}

/** Las mismas filas, con `unidad_precio` solo en las que tienen una. Las demás quedan como llegaron. */
export function conUnidadDePrecio<T extends { id: string }>(filas: T[], unidades: Unidades): Array<T & { unidad_precio?: string | null }> {
  if (unidades.size === 0) return filas;
  return filas.map((fila) => {
    const unidad = unidades.get(fila.id);
    return unidad ? { ...fila, unidad_precio: unidad } : fila;
  });
}
