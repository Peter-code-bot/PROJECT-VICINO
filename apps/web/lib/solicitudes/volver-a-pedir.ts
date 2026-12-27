import type { SupabaseClient } from "@supabase/supabase-js";
import { CATEGORIES, PUBLIC_LOCATION_FALLBACK, TITULO_DE_SOLICITUD_MAXIMO } from "@vicino/shared";
import type { BorradorDeSolicitud } from "@/components/solicitudes/create-request-drawer";
import { cortarTexto } from "@/lib/cortar-texto";
import { reportarError } from "@/lib/observability/reportar";
import type { Database } from "@/types/database.types";

export interface SolicitudPorRepetir {
  id: string;
  title: string;
  description: string | null;
  budget_estimated: number | null;
  categories: ReadonlyArray<{ slug: string }>;
}

/** El punto de una solicitud propia. Nulo si no se supo: el formulario se abre igual y la zona se elige ahí. */
async function zonaDeMiSolicitud(supabase: SupabaseClient<Database>, id: string): Promise<{ lat: number; lng: number } | null> {
  const { data, error } = await supabase.rpc("zona_de_mi_solicitud", { p_solicitud: id });
  // PGRST202: la base todavía no tiene la función. Sin código no contestó la base: se cortó la red.
  if (error?.code && error.code !== "PGRST202") {
    reportarError(error, { level: "warning", tags: { surface: "solicitudes", query: "zona_de_mi_solicitud" } });
  }
  const { lat, lng } = (data ?? {}) as { lat?: unknown; lng?: unknown };
  return typeof lat === "number" && typeof lng === "number" ? { lat, lng } : null;
}

/** El formulario de siempre con lo que decía esa solicitud, menos la foto y cuánto duraba. */
export async function borradorDe(supabase: SupabaseClient<Database>, solicitud: SolicitudPorRepetir): Promise<BorradorDeSolicitud> {
  const zona = await zonaDeMiSolicitud(supabase, solicitud.id);
  return {
    title: cortarTexto(solicitud.title, TITULO_DE_SOLICITUD_MAXIMO),
    description: solicitud.description ?? "",
    budget: solicitud.budget_estimated ? String(solicitud.budget_estimated) : "",
    expiryHours: 72,
    // Una categoría que ya no está en la lista haría que se rechazara al publicar.
    categories: CATEGORIES.filter(({ slug }) => solicitud.categories.some((suya) => suya.slug === slug)).map(({ slug, name }) => ({ slug, nombre: name })),
    imageFile: null,
    locationData: zona ? { ...zona, address: PUBLIC_LOCATION_FALLBACK } : { lat: 0, lng: 0, address: "" },
  };
}
