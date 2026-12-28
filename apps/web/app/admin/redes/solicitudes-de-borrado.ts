import "server-only";

/**
 * Quién pidió en Meta que se borre lo suyo y sigue abierta. La base solo se lo dice al servidor, y sin decir de quién es:
 * antes de llamar aquí hay que comprobar que quien pide es un administrador.
 */
import * as Sentry from "@sentry/nextjs";
import { formatDate } from "@vicino/shared";
import { z } from "zod";
import { NOMBRE_DE_RED } from "@/lib/redes/presentacion";
import { createAdminClient } from "@/lib/supabase/admin";

const DIA_MS = 24 * 60 * 60 * 1000;
const NOMBRES = { ...NOMBRE_DE_RED, whatsapp: "WhatsApp" };

const leidas = z.object({
  sin_anotar: z.number(),
  solicitudes: z.array(z.object({
    codigo: z.string(),
    encontrada: z.boolean(),
    recibida_at: z.string(),
    redes: z.array(z.enum(["instagram", "messenger", "whatsapp"])),
  })),
});

/**
 * Qué le falta:
 *   esperar  se borra sola, en la tarea de la madrugada.   tarde    esa tarea ya pasó y sigue abierta.
 *   cerrar   no se encontró nada suyo.                     revisar  tampoco, pero hay cuentas sin anotar de quién son.
 *   repetir  ya se anotó una cuenta a su nombre, y falta repetir la solicitud.
 */
export type QueFalta = "esperar" | "tarde" | "cerrar" | "revisar" | "repetir";

export interface SolicitudesDeBorrado {
  /** Cuentas conectadas de las que no se sabe quién las conectó. */
  sinAnotar: number;
  /** De la más vieja a la más nueva. */
  abiertas: Array<{ codigo: string; redes: string[]; llego: string; dias: number; falta: QueFalta }>;
}

function queFalta({ encontrada, redes }: { encontrada: boolean; redes: readonly string[] }, dias: number, sinAnotar: number): QueFalta {
  if (encontrada) return dias === 0 ? "esperar" : "tarde";
  if (redes.length > 0) return "repetir";
  return sinAnotar > 0 ? "revisar" : "cerrar";
}

/** Null: no se supo. La pantalla lo dice, y no lo confunde con que no haya ninguna. */
export async function solicitudesDeBorrado(): Promise<SolicitudesDeBorrado | null> {
  try {
    const { data, error } = await createAdminClient().rpc("solicitudes_de_borrado_abiertas");
    if (error) throw error;
    const { sin_anotar: sinAnotar, solicitudes } = leidas.parse(data);
    const ahora = Date.now();
    return {
      sinAnotar,
      abiertas: solicitudes.map((solicitud) => {
        const dias = Math.max(0, Math.floor((ahora - Date.parse(solicitud.recibida_at)) / DIA_MS));
        return {
          codigo: solicitud.codigo,
          redes: solicitud.redes.map((red) => NOMBRES[red]),
          llego: formatDate(solicitud.recibida_at),
          dias,
          falta: queFalta(solicitud, dias, sinAnotar),
        };
      }),
    };
  } catch (error) {
    Sentry.captureException(error, { tags: { action: "solicitudesDeBorrado" } });
    return null;
  }
}
