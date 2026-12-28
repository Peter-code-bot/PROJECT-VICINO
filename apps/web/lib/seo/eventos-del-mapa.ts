import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { estadoDelEvento, urlPublicaEvento, type DetalleEventoLeido } from "@/lib/comunidades/eventos/vista-evento";
import { reportarError } from "@/lib/observability/reportar";
import { createAdminClient } from "@/lib/supabase/admin";

const TOPE = 1_000;
/** Lo más que dura un evento (community_events_fin_valido). */
const DURACION_MAXIMA_MS = 14 * 24 * 60 * 60 * 1_000;

type FilaDelMapa = Pick<DetalleEventoLeido, "id" | "community_id" | "inicia_at" | "termina_at" | "cancelado_at" | "cupo" | "asistentes_count">;

/**
 * Las direcciones de los eventos que cualquiera puede abrir sin sesión, con las mismas condiciones que su página
 * (leerEventoPublico), y que todavía no pasan. Si no se pueden leer, el mapa del sitio sale sin ellas.
 */
export async function eventosDelMapa(ahora = new Date()): Promise<string[]> {
  try {
    const admin = createAdminClient() as unknown as SupabaseClient;
    const { data, error } = await admin
      .from("community_events")
      .select("id, community_id, inicia_at, termina_at, cancelado_at, cupo, asistentes_count, communities!community_events_community_id_fkey!inner(id)")
      .is("cancelado_at", null)
      .eq("oculto_por_moderacion", false)
      .eq("communities.es_privada", false)
      .eq("communities.is_hidden", false)
      .is("communities.archived_at", null)
      .gte("inicia_at", new Date(ahora.getTime() - DURACION_MAXIMA_MS).toISOString())
      .order("inicia_at")
      .limit(TOPE)
      .returns<FilaDelMapa[]>();
    if (error) throw error;
    return data.filter((evento) => !estadoDelEvento(evento, ahora).terminado).map((evento) => urlPublicaEvento(evento.community_id, evento.id));
  } catch (error) {
    reportarError(error, { tags: { action: "sitemap", step: "eventos" }, level: "warning" });
    return [];
  }
}
