import "server-only";

/**
 * Cómo va lo que alguien pidió que se borre desde Meta. Lo lee, sin sesión, la página de la
 * solicitud (app/borrado-de-datos/[codigo]): cuándo llegó, si aquí había algo suyo y si ya
 * terminó. De quién es no sale de la base.
 */
import * as Sentry from "@sentry/nextjs";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";

/** El código que da la base (pedir_borrado_de_meta). */
export const RE_CODIGO_DE_BORRADO = /^[0-9a-f]{32}$/;

const solicitudSchema = z.object({ recibida_at: z.iso.datetime({ offset: true }), encontrada: z.boolean(), terminada: z.boolean() });

export interface SolicitudDeBorrado {
  recibidaAt: string;
  /** Si aquí hubo una llave de esa persona. Sin ninguna no se le quitó nada, y no se le dice que sí. */
  encontrada: boolean;
  terminada: boolean;
}

/** `sin_base`: no se supo. Uno con otra forma no llega a la base. */
export async function verSolicitudDeBorrado(codigo: string): Promise<SolicitudDeBorrado | "no_existe" | "sin_base"> {
  if (!RE_CODIGO_DE_BORRADO.test(codigo)) return "no_existe";
  let falla: string;
  try {
    const { data, error } = await createAdminClient().rpc("ver_solicitud_de_borrado", { p_codigo: codigo });
    if (!error && data === null) return "no_existe";
    const leida = solicitudSchema.safeParse(data);
    if (leida.success) return { recibidaAt: leida.data.recibida_at, encontrada: leida.data.encontrada, terminada: leida.data.terminada };
    falla = error ? error.code || "sin_respuesta" : "forma_inesperada";
  } catch (error) {
    falla = error instanceof Error ? error.name : "desconocido";
  }
  Sentry.captureException(new Error("No se pudo ver una solicitud de borrado"), { tags: { action: "solicitud-de-borrado", codigo: falla } });
  return "sin_base";
}
