import type { SupabaseClient } from "@supabase/supabase-js";
import type { RequestCardData } from "@/components/solicitudes/request-card";
import type { Database } from "@/types/database.types";
import { REQUEST_REFRESH_MAX, requestFromRow, type RequestCursor } from "./request-feed";

type Cliente = SupabaseClient<Database>;
interface Zona { lat: number; lng: number; radius: number }

/** Las que caben en una fila. */
export const OPORTUNIDADES_MAX = 12;
/** Hasta donde se busca hacia atras: cuatro paginas son casi 200 solicitudes de la zona. */
const PAGINAS_MAX = 4;

/** Las categorias de lo que esta cuenta tiene publicado, aunque hoy este en pausa o agotado. Vacio: no vende. */
export async function categoriasQueVende(supabase: Cliente, userId: string): Promise<string[]> {
  const { data } = await supabase
    .from("products_services")
    .select("product_categories(categories(slug))")
    .eq("creador_id", userId)
    .in("estatus", ["disponible", "pausado", "agotado"])
    .throwOnError();
  return [...new Set(data.flatMap(({ product_categories }) => product_categories.flatMap(({ categories }) => categories?.slug ?? [])))];
}

/**
 * Las solicitudes abiertas de la zona que piden algo de esas categorias, de la mas nueva a la mas vieja.
 * Sale de la misma lista que ya ve cualquiera en Solicitudes, asi que no ensena ningun dato nuevo. Sin las
 * propias ni las que ya tienen su oferta: ahi no hay nada que ofrecer.
 */
export async function oportunidadesDeVenta(supabase: Cliente, userId: string, zona: Zona, categorias: readonly string[]): Promise<RequestCardData[]> {
  const encontradas: RequestCardData[] = [];
  let cursor = null as RequestCursor | null;
  for (let pagina = 0; pagina < PAGINAS_MAX && encontradas.length < OPORTUNIDADES_MAX; pagina++) {
    const { data }: { data: Database["public"]["Functions"]["feed_nearby_requests_v2"]["Returns"] } = await supabase.rpc("feed_nearby_requests_v2", {
      user_lat: zona.lat, user_lng: zona.lng, radius_meters: Math.max(1000, Math.min(50000, zona.radius)),
      result_limit: REQUEST_REFRESH_MAX, cursor_time: cursor?.created_at, cursor_id: cursor?.id,
    }).throwOnError();
    const mias = data
      .filter(({ buyer_id }) => buyer_id !== userId)
      .flatMap((fila) => requestFromRow(fila) ?? [])
      .filter(({ categories }) => categories.some(({ slug }) => categorias.includes(slug)));
    if (mias.length > 0) {
      const { data: ofertas } = await supabase
        .from("request_responses").select("request_id").eq("seller_id", userId).in("request_id", mias.map(({ id }) => id)).throwOnError();
      const conOferta = new Set(ofertas.map(({ request_id }) => request_id));
      encontradas.push(...mias.filter(({ id }) => !conOferta.has(id)));
    }
    const ultima = data.at(-1);
    if (!ultima || data.length < REQUEST_REFRESH_MAX) break;
    cursor = { created_at: ultima.created_at, id: ultima.id };
  }
  return encontradas.slice(0, OPORTUNIDADES_MAX);
}
