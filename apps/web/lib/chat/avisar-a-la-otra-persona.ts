import "server-only";

import * as Sentry from "@sentry/nextjs";
import type { ContextoChat } from "@/lib/chat/contexto";
import { enviarMensaje } from "@/lib/chat/nucleos/enviar";
import { createAdminClient } from "@/lib/supabase/admin";

export interface AvisoDoble {
  /** La accion que avisa, para encontrarla en Sentry. */
  accion: string;
  /** A quien le llega: nunca es `ctx.userId`. */
  otra: string;
  campana: { tipo: string; titulo: string; mensaje: string; data: Record<string, string | null> };
  /** Lo que queda escrito en el chat, con las palabras de `ctx.userId`. */
  texto: string;
  /** El chat donde se escribe. Sin el, el de las dos personas. */
  chatId?: string | null;
}

/**
 * Le dice a la otra persona lo que `ctx.userId` acaba de hacer: en su campana y
 * con un mensaje en el chat de los dos. El mensaje es el que suena en el telefono
 * (send-push no escucha notifications); la campana llega aunque ya no se
 * puedan escribir. Uno que falla no impide el otro, y ninguno lanza: lo que se
 * avisa ya quedo guardado.
 *
 * Quien llama ya comprobo que `ctx.userId` y `otra` son las dos personas.
 */
export async function avisarALaOtraPersona(ctx: ContextoChat, aviso: AvisoDoble): Promise<void> {
  await Promise.all([avisarEnLaCampana(aviso), avisarEnElChat(ctx, aviso)]);
}

/** Con el cliente de servicio: notifications no tiene policy de INSERT. */
async function avisarEnLaCampana({ accion, otra, campana }: AvisoDoble): Promise<void> {
  try {
    const { error } = await createAdminClient().from("notifications").insert({ user_id: otra, ...campana });
    if (error) throw error;
  } catch (error) {
    Sentry.captureException(error, { tags: { action: accion, step: "aviso_campana" } });
  }
}

async function avisarEnElChat(ctx: ContextoChat, { accion, otra, texto, chatId }: AvisoDoble): Promise<void> {
  try {
    const chat = chatId ?? (await chatDeLosDos(ctx, otra));
    if (!chat) return;

    const envio = await enviarMensaje(ctx, { chatId: chat, texto, adjuntos: [], avisoAutomatico: true });
    // Puede ser normal: entre dos cuentas bloqueadas no entran mensajes.
    if ("error" in envio) console.warn(`[${accion}] el aviso no llego al chat:`, envio.error);
  } catch (error) {
    Sentry.captureException(error, { tags: { action: accion, step: "aviso_chat" } });
  }
}

/** Hay un chat por pareja y pudo abrirlo cualquiera de las dos. */
async function chatDeLosDos({ supabase, userId }: ContextoChat, otra: string): Promise<string | null> {
  const { data, error } = await supabase
    .from("chats")
    .select("id")
    .or(`and(comprador_id.eq.${userId},vendedor_id.eq.${otra}),and(comprador_id.eq.${otra},vendedor_id.eq.${userId})`)
    .maybeSingle();
  if (error) throw error;
  return data?.id ?? null;
}
