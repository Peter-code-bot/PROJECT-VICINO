import "server-only";
import * as Sentry from "@sentry/nextjs";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";

type ClienteDeServicio = SupabaseClient<Database>;

/** Tipo de cada cuenta interna, por id en minusculas. */
export type ResultadoInternas = { ok: true; tipos: ReadonlyMap<string, string> } | { ok: false };

/**
 * Las cuentas de public.cuentas_internas con su tipo.
 *
 * La tabla no tiene grants para anon ni authenticated (que una cuenta sea
 * interna no es dato publico): se lee con el cliente de servicio, y quien
 * llame tiene que haber pasado antes por requireAdminPage(). «Contenido oculto»
 * tambien la abre un moderador, pero solo filtra con ella: no se la ensena.
 *
 * PostgREST corta las respuestas a 1000 filas sin avisar. Si el conteo exacto
 * no coincide con las filas recibidas, devuelve error en vez de una lista
 * incompleta: contar de mas en silencio es justo lo que se esta arreglando.
 */
export async function leerCuentasInternas(admin: ClienteDeServicio): Promise<ResultadoInternas> {
  const { data, count, error } = await admin.from("cuentas_internas").select("user_id, tipo", { count: "exact" });
  if (error || !data || count === null || count !== data.length) {
    Sentry.captureException(
      error ?? new Error(`cuentas_internas incompleta: ${data?.length ?? 0} filas de ${count ?? "?"}`),
      { tags: { action: "admin.cuentas_internas" } },
    );
    return { ok: false };
  }
  return { ok: true, tipos: new Map(data.map((fila) => [fila.user_id.toLowerCase(), fila.tipo])) };
}
