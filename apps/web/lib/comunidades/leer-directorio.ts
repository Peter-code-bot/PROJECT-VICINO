import "server-only";
import * as Sentry from "@sentry/nextjs";
import type { PostgrestError } from "@supabase/supabase-js";
import type { createClient } from "@/lib/supabase/server";
import { conUnidadDePrecio, leerUnidadesDePrecio } from "@/lib/precio/leer-unidades";
import {
  PAGINA_COMERCIOS,
  PRODUCTOS_POR_COMERCIO,
  juntarComercios,
  siguienteCursorDirectorio,
  type ComercioDelDirectorio,
  type CursorDirectorio,
  type EstadoDirectorio,
  type ProductoLeido,
} from "./directorio";

type ClienteServidor = Awaited<ReturnType<typeof createClient>>;

export interface PaginaDirectorio {
  comercios: ComercioDelDirectorio[];
  cursor: CursorDirectorio | null;
}

/**
 * Una pagina del directorio con la vista previa de productos de cada comercio.
 *
 * La lista de comercios es la lectura que manda: si falla, sale el error de la
 * base tal cual (la pagina decide que pintar). La vista previa es un extra: si
 * productos_de_comercios falla, la pagina sale igual, con los comercios sin
 * productos, y a Sentry va el error (decision 19 de la fase 1: un extra nunca
 * tumba lo demas).
 */
export async function leerPaginaDirectorio(
  supabase: ClienteServidor,
  communityId: string,
  despues: CursorDirectorio | null,
): Promise<{ data: PaginaDirectorio } | { error: PostgrestError }> {
  const { data, error } = await supabase.rpc("comercios_de_comunidad", {
    p_community_id: communityId,
    p_limite: PAGINA_COMERCIOS,
    ...(despues ? { p_despues_nombre: despues.nombreOrden, p_despues_id: despues.userId } : {}),
  });
  if (error) return { error };
  const filas = data ?? [];

  let productos: ProductoLeido[] = [];
  if (filas.length > 0) {
    try {
      const r = await supabase.rpc("productos_de_comercios", {
        p_creadores: filas.map((f) => f.user_id),
        p_por_comercio: PRODUCTOS_POR_COMERCIO,
      });
      if (r.error) Sentry.captureException(r.error, { tags: { action: "productos_de_comercios" } });
      else productos = r.data ?? [];
    } catch (e) {
      Sentry.captureException(e, { tags: { action: "productos_de_comercios" } });
    }
  }

  const unidades = await leerUnidadesDePrecio(supabase, productos.map(({ id }) => id));
  return {
    data: {
      comercios: juntarComercios(filas, conUnidadDePrecio(productos, unidades)),
      cursor: siguienteCursorDirectorio(filas),
    },
  };
}

/** La fila de estado (total, aparezco, puedo_aparecer), o el error de la base. */
export async function leerEstadoDirectorio(
  supabase: ClienteServidor,
  communityId: string,
): Promise<{ data: EstadoDirectorio } | { error: PostgrestError }> {
  const { data, error } = await supabase.rpc("estado_directorio_comunidad", { p_community_id: communityId });
  if (error) return { error };
  return { data: data?.[0] ?? { total: 0, aparezco: false, puedo_aparecer: false } };
}
