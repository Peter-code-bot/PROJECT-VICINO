"use server";

import { avisarCancelacion } from "@/lib/citas/avisar-cancelacion";
import { citaPasada } from "@/lib/citas/pasada";
import { publicacionesDeCitas } from "@/lib/citas/publicaciones";
import { revalidatePath } from "@/lib/revalidate-session";
import { createClient } from "@/lib/supabase/server";
import { enforce, writeRateLimit } from "@/lib/rate-limit";
import * as Sentry from "@sentry/nextjs";
import { traducirError } from "@/lib/errores/traducir";
import { partesEnPuebla } from "@/lib/comunidades/eventos/hora-puebla";

export async function cancelAppointment(appointmentId: string): Promise<{ ok: boolean; message?: string }> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, message: "No autenticado" };

  // Misma cubeta `write:` que el resto de escrituras, NO un identificador
  // propio: en Upstash la clave es prefijo + identificador, asi que inventar
  // uno nuevo aqui no compartiria cuota, abriria una paralela y subiria el
  // techo real por usuario sin que nadie lo decidiera. Es el fallo que ya
  // tiene `follow:`.
  const rate = await enforce(writeRateLimit, `write:${user.id}`);
  if (!rate.ok) return { ok: false, message: rate.error };

  const { data: cita } = await supabase
    .from("appointments")
    .select("id, buyer_id, seller_id, status, appointment_date, appointment_start, appointment_end, products_services(titulo)")
    .eq("id", appointmentId)
    .single();

  if (!cita) return { ok: false, message: "Cita no encontrada" };
  if (cita.buyer_id !== user.id && cita.seller_id !== user.id) {
    return { ok: false, message: "No tienes permiso" };
  }

  /** La pantalla todavía la ofrecía: además de decirlo, se vuelve a leer. */
  const yaNoSePuede = async (message: string) => {
    await revalidatePath("/citas");
    await revalidatePath(`/citas/${appointmentId}`);
    return { ok: false, message };
  };
  if (cita.status === "cancelled") return yaNoSePuede("La cita ya está cancelada");
  if (cita.status === "completed") return yaNoSePuede("No puedes cancelar una cita completada");

  // La cita guarda su dia y su hora en Puebla; el servidor corre en UTC.
  const ahora = partesEnPuebla(new Date().toISOString());
  const inicio = `${cita.appointment_date} ${cita.appointment_start.slice(0, 5)}`;
  if (inicio <= `${ahora.fecha} ${ahora.hora}`) {
    return yaNoSePuede(citaPasada(cita, ahora) ? "No puedes cancelar una cita pasada" : "Tu cita ya empezó: ya no se puede cancelar.");
  }

  const { error } = await supabase
    .from("appointments")
    .update({ status: "cancelled" })
    .eq("id", appointmentId);

  if (error) return { ok: false, message: traducirError(error, "No se pudo cancelar la cita. Intenta de nuevo.", (e) => Sentry.captureException(e, { tags: { action: "cancelAppointment" } })) };

  const publicacion = cita.products_services ?? (await publicacionesDeCitas(supabase, [cita])).get(cita.id);
  await avisarCancelacion({ supabase, userId: user.id }, { ...cita, titulo: publicacion?.titulo ?? null });

  await revalidatePath("/citas");
  await revalidatePath(`/citas/${appointmentId}`);

  return { ok: true };
}
