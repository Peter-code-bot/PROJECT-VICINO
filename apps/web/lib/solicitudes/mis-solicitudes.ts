import type { SupabaseClient } from "@supabase/supabase-js";
import { partesEnPuebla } from "@/lib/comunidades/eventos/hora-puebla";
import type { Database } from "@/types/database.types";
import type { SolicitudPorRepetir } from "./volver-a-pedir";

export interface MiSolicitud extends SolicitudPorRepetir {
  abierta: boolean;
  /** «Abierta hasta el 3 de enero», «Venció el 12 de julio» o «Cerrada». */
  comoEsta: string;
  ofertas: number;
}

const diaYMes = new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "long", timeZone: "UTC" });
const conAnio = new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/** Con la fecha de Puebla. Una abierta dura a lo más una semana, así que el año solo sale en las vencidas de otro año. La ficha dice lo mismo. */
export function leerEstado(status: Database["public"]["Enums"]["request_status"], expiresAt: string, ahora: Date): Pick<MiSolicitud, "abierta" | "comoEsta"> {
  if (status === "closed") return { abierta: false, comoEsta: "Cerrada" };
  const { fecha } = partesEnPuebla(expiresAt);
  const dia = new Date(`${fecha}T00:00:00Z`);
  // La base la marca vencida unos minutos después de su hora: aquí manda la hora, como en la ficha.
  if (status === "open" && new Date(expiresAt) > ahora) return { abierta: true, comoEsta: `Abierta hasta el ${diaYMes.format(dia)}` };
  const deEsteAnio = fecha.slice(0, 4) === partesEnPuebla(ahora.toISOString()).fecha.slice(0, 4);
  return { abierta: false, comoEsta: `Venció el ${(deEsteAnio ? diaYMes : conAnio).format(dia)}` };
}

/** Lo que ha pedido esta cuenta, de lo más nuevo a lo más viejo y esté como esté. Lanza si no se pudo leer. */
export async function misSolicitudes(supabase: SupabaseClient<Database>, userId: string, cuantas: number): Promise<{ solicitudes: MiSolicitud[]; hayMas: boolean }> {
  const { data } = await supabase
    .from("purchase_requests")
    // Cuenta las mismas ofertas que la ficha: las de una cuenta que ya no se puede ver no salen en ninguna.
    .select(`id, title, description, budget_estimated, status, expires_at,
      purchase_request_categories(categories(slug)),
      request_responses(id, profiles!request_responses_seller_id_fkey!inner(id))`)
    .eq("buyer_id", userId)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(cuantas + 1)
    .throwOnError();
  const ahora = new Date();
  return {
    solicitudes: data.slice(0, cuantas).map(({ status, expires_at, purchase_request_categories, request_responses, ...fila }) => ({
      ...fila,
      ...leerEstado(status, expires_at, ahora),
      categories: purchase_request_categories.flatMap(({ categories }) => categories ?? []),
      ofertas: request_responses.length,
    })),
    hayMas: data.length > cuantas,
  };
}
