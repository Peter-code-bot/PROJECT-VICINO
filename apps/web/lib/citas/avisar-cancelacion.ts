import "server-only";

import * as Sentry from "@sentry/nextjs";
import type { ContextoChat } from "@/lib/chat/contexto";
import { enviarMensaje } from "@/lib/chat/nucleos/enviar";
import { createAdminClient } from "@/lib/supabase/admin";

export interface CitaCancelada {
  id: string;
  buyer_id: string;
  seller_id: string;
  appointment_date: string;
  appointment_start: string;
  /** Titulo de la publicacion, o null si quien cancela ya no puede leerla. */
  titulo: string | null;
}

/**
 * Le dice a la otra persona que la cita ya no va: en su campana y con un
 * mensaje en el chat de los dos. El mensaje es el que suena en el telefono
 * (send-push no escucha notifications); la campana llega aunque ya no se
 * puedan escribir. Uno que falla no impide el otro ni deshace la cancelacion.
 *
 * Quien llama ya comprobo que `ctx.userId` es una de las dos personas de la
 * cita y que la cancelacion quedo guardada.
 */
export async function avisarCancelacion(ctx: ContextoChat, cita: CitaCancelada): Promise<void> {
  const [, mes, dia] = cita.appointment_date.split("-");
  const [hora = 0, minuto = 0] = cita.appointment_start.split(":").map(Number);
  const cual =
    `la cita${cita.titulo ? ` para "${cita.titulo}"` : ""} del ${dia}/${mes} a las ` +
    `${hora % 12 || 12}:${String(minuto).padStart(2, "0")} ${hora < 12 ? "AM" : "PM"}.`;

  await Promise.all([
    avisarEnLaCampana(ctx.userId === cita.buyer_id ? cita.seller_id : cita.buyer_id, cita, `Cancelaron ${cual}`),
    avisarEnElChat(ctx, cita, `Cancelé ${cual}`),
  ]);
}

/** Con el cliente de servicio: notifications no tiene policy de INSERT. */
async function avisarEnLaCampana(destinatario: string, cita: CitaCancelada, mensaje: string): Promise<void> {
  try {
    const { error } = await createAdminClient().from("notifications").insert({
      user_id: destinatario,
      tipo: "cita_cancelada",
      titulo: "Cita cancelada",
      mensaje,
      data: {
        appointment_id: cita.id,
        appointment_date: cita.appointment_date,
        appointment_start: cita.appointment_start,
      },
    });
    if (error) throw error;
  } catch (error) {
    Sentry.captureException(error, { tags: { action: "cancelAppointment", step: "aviso_campana" } });
  }
}

async function avisarEnElChat(ctx: ContextoChat, cita: CitaCancelada, texto: string): Promise<void> {
  const { buyer_id: compra, seller_id: vende } = cita;
  try {
    // Hay un chat por pareja y pudo abrirlo cualquiera de las dos.
    const { data: chat, error } = await ctx.supabase
      .from("chats")
      .select("id")
      .or(`and(comprador_id.eq.${compra},vendedor_id.eq.${vende}),and(comprador_id.eq.${vende},vendedor_id.eq.${compra})`)
      .maybeSingle();
    if (error) throw error;
    if (!chat) return;

    const envio = await enviarMensaje(ctx, { chatId: chat.id, texto, adjuntos: [], avisoAutomatico: true });
    // Puede ser normal: entre dos cuentas bloqueadas no entran mensajes.
    if ("error" in envio) console.warn("[citas] la cancelacion no llego al chat:", envio.error);
  } catch (error) {
    Sentry.captureException(error, { tags: { action: "cancelAppointment", step: "aviso_chat" } });
  }
}
