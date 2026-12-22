import "server-only";
import { publicProfileName } from "@vicino/shared";
import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import { firmarImagenesComunidad } from "../media";
import type { DetalleEventoLeido } from "./vista-evento";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface FilaEventoTabla {
  id: string;
  community_id: string;
  titulo: string;
  descripcion: string;
  inicia_at: string;
  termina_at: string | null;
  lugar_nombre: string;
  lugar_direccion: string | null;
  lugar_lat: number | null;
  lugar_lng: number | null;
  foto_path: string | null;
  cupo: number | null;
  asistentes_count: number;
  cancelado_at: string | null;
  oculto_por_moderacion: boolean;
}

export type ResultadoEventoPublico =
  | { estado: "no_encontrado" }
  | { estado: "privada" }
  | {
      estado: "publico";
      evento: DetalleEventoLeido & { foto_url: string | null };
      organizadorNombre: string | null;
    }
  | { estado: "error"; error: PostgrestError };

/**
 * Lee un evento para visitantes sin sesion usando service_role solo si la
 * comunidad esta viva y es publica (`es_privada = false`). Si la comunidad
 * esta viva y es privada responde `privada` ANTES de consultar `community_events`
 * para no filtrar si un UUID de evento existe dentro de una comunidad privada.
 *
 * Un evento cancelado se sigue leyendo (quien tenga el enlace ve que ya no se
 * hace), pero sin direccion ni punto del mapa: ya no hay a donde llegar.
 */
export async function leerEventoPublico(
  communityId: string,
  eventId: string,
): Promise<ResultadoEventoPublico> {
  if (!UUID_RE.test(communityId) || !UUID_RE.test(eventId)) {
    return { estado: "no_encontrado" };
  }

  const admin = createAdminClient();
  const comunidadR = await admin
    .from("communities")
    .select(
      "id, nombre, es_privada, is_hidden, archived_at, owner_id, organizador_id, organizador_verificado_at",
    )
    .eq("id", communityId)
    .maybeSingle();

  if (comunidadR.error) {
    return { estado: "error", error: comunidadR.error };
  }

  const comunidad = comunidadR.data;
  if (!comunidad || comunidad.is_hidden || comunidad.archived_at !== null) {
    return { estado: "no_encontrado" };
  }
  if (comunidad.es_privada) {
    return { estado: "privada" };
  }

  const tieneOrganizadorVigente =
    comunidad.organizador_verificado_at !== null &&
    comunidad.organizador_id !== null &&
    comunidad.organizador_id === comunidad.owner_id;

  const clienteTabla = admin as unknown as SupabaseClient;

  const [eventoR, organizadorR] = await Promise.all([
    clienteTabla
      .from("community_events")
      .select(
        "id, community_id, titulo, descripcion, inicia_at, termina_at, lugar_nombre, lugar_direccion, lugar_lat, lugar_lng, foto_path, cupo, asistentes_count, cancelado_at, oculto_por_moderacion",
      )
      .eq("id", eventId)
      .eq("community_id", comunidad.id)
      .maybeSingle<FilaEventoTabla>(),
    tieneOrganizadorVigente && comunidad.organizador_id
      ? admin
          .from("profiles")
          .select("nombre, es_vendedor, seller_type, nombre_negocio, is_hidden")
          .eq("id", comunidad.organizador_id)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);

  if (eventoR.error) {
    return { estado: "error", error: eventoR.error };
  }

  const fila = eventoR.data;
  if (
    !fila ||
    fila.oculto_por_moderacion !== false ||
    fila.community_id.toLowerCase() !== comunidad.id.toLowerCase()
  ) {
    return { estado: "no_encontrado" };
  }

  let fotoUrl: string | null = null;
  if (typeof fila.foto_path === "string" && fila.foto_path.length > 0) {
    const firmas = await firmarImagenesComunidad(clienteTabla, [fila.foto_path]);
    fotoUrl = firmas.get(fila.foto_path) ?? null;
  }

  let organizadorNombre: string | null = null;
  if (!organizadorR.error && organizadorR.data && organizadorR.data.is_hidden === false) {
    organizadorNombre = publicProfileName(organizadorR.data, "").trim() || null;
  }

  const cancelado = fila.cancelado_at !== null;
  const evento: DetalleEventoLeido & { foto_url: string | null } = {
    id: fila.id,
    community_id: fila.community_id,
    titulo: fila.titulo,
    descripcion: fila.descripcion ?? "",
    inicia_at: fila.inicia_at,
    termina_at: fila.termina_at,
    lugar_nombre: fila.lugar_nombre,
    lugar_direccion: cancelado ? null : fila.lugar_direccion,
    lugar_lat: cancelado ? null : fila.lugar_lat,
    lugar_lng: cancelado ? null : fila.lugar_lng,
    foto_path: fila.foto_path,
    cupo: fila.cupo,
    asistentes_count: fila.asistentes_count,
    cancelado_at: fila.cancelado_at,
    post_id: null,
    yo_asisto: false,
    community_nombre: comunidad.nombre,
    es_privada: false,
    soy_miembro: false,
    soy_mando: false,
    foto_url: fotoUrl,
  };

  return { estado: "publico", evento, organizadorNombre };
}
