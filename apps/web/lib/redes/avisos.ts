/**
 * Que Meta deje de avisar de una pagina: al desconectarla en /admin/redes y al darse
 * de baja su negocio. Borrar sus filas no basta, Meta no se entera.
 */
import "server-only";

import { after } from "next/server";
import * as Sentry from "@sentry/nextjs";

import { BANDEJA_META_ACTIVA } from "@/lib/redes/bandera";
import { configuracionMeta } from "@/lib/redes/config";
import { clienteDePagina, quitarSuscripcion, type FalloDeMeta } from "@/lib/redes/graph";
import type { createClient } from "@/lib/supabase/server";

type Cliente = Awaited<ReturnType<typeof createClient>>;

/** `null` si Meta deja de avisar de esa pagina. */
export async function quitarAvisos(paginaId: string): Promise<FalloDeMeta | null> {
  const config = configuracionMeta();
  if (!config) return { ok: false, codigo: null, detalle: "Servidor sin token de Meta" };
  const pagina = await clienteDePagina(config, paginaId);
  const quitada = pagina.ok ? await quitarSuscripcion(pagina.cliente, paginaId) : pagina;
  return quitada.ok ? null : quitada;
}

/**
 * Las paginas de quien se da de baja. Se leen antes de borrar: con su perfil se va
 * tambien esa lista. Si no se puede leer, la baja sigue.
 */
export async function paginasDe(supabase: Cliente, negocioId: string): Promise<string[]> {
  if (!BANDEJA_META_ACTIVA) return [];
  const { data, error } = await supabase.from("canales_meta").select("pagina_id").eq("negocio_id", negocioId);
  if (error) {
    Sentry.captureException(error, { tags: { action: "account/delete", step: "paginas_meta" } });
    return [];
  }
  // Messenger e Instagram de un negocio comparten pagina.
  return [...new Set(data.map((canal) => canal.pagina_id))];
}

/** Ya con la baja contestada. Si Meta no quiere, queda anotado de que pagina hay que quitarlos a mano. */
export function quitarAvisosTrasLaBaja(paginas: string[]): void {
  if (paginas.length === 0) return;
  after(async () => {
    for (const paginaId of paginas) {
      const fallo = await quitarAvisos(paginaId);
      if (!fallo) continue;
      Sentry.captureMessage("Meta no quito los avisos de una pagina dada de baja", {
        level: "warning",
        tags: { action: "account/delete", codigo: String(fallo.codigo) },
        extra: { paginaId, detalle: fallo.detalle },
      });
      // Sentry vacia su cola al responder, y esto corre despues.
      await Sentry.flush(2000);
    }
  });
}
