import "server-only";

import { avisarALaOtraPersona } from "@/lib/chat/avisar-a-la-otra-persona";
import type { ContextoChat } from "@/lib/chat/contexto";
import { diaYHora } from "./dia-y-hora";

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
 * Le dice a la otra persona que la cita ya no va. Un aviso que falla no deshace
 * la cancelacion (ver avisarALaOtraPersona).
 *
 * Quien llama ya comprobo que `ctx.userId` es una de las dos personas de la
 * cita y que la cancelacion quedo guardada.
 */
export async function avisarCancelacion(ctx: ContextoChat, cita: CitaCancelada): Promise<void> {
  const cual = `la cita${cita.titulo ? ` para "${cita.titulo}"` : ""} del ${diaYHora(cita.appointment_date, cita.appointment_start)}.`;

  await avisarALaOtraPersona(ctx, {
    accion: "cancelAppointment",
    otra: ctx.userId === cita.buyer_id ? cita.seller_id : cita.buyer_id,
    campana: {
      tipo: "cita_cancelada",
      titulo: "Cita cancelada",
      mensaje: `Cancelaron ${cual}`,
      data: {
        appointment_id: cita.id,
        appointment_date: cita.appointment_date,
        appointment_start: cita.appointment_start,
      },
    },
    texto: `Cancelé ${cual}`,
  });
}
