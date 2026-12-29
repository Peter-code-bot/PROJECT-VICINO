import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

import { conAviso } from "../_shared/avisar-a-sentry.ts";
import { fechasEnPuebla, recordatoriosPorEnviar } from "./recordatorios.ts";

async function igualEnTiempoConstante(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const ba = new Uint8Array(ha);
  const bb = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < ba.length; i++) diff |= ba[i]! ^ bb[i]!;
  return diff === 0;
}

Deno.serve(conAviso("send-appointment-reminders", async (req, anotar) => {
  // Defense in depth (mirror recompute-rankings/index.ts:25-39): pg_cron drives
  // this every 30 minutes from supabase/migrations/20260531000001_pg_cron_schedules.sql,
  // but reject any request without the shared CRON_SECRET bearer to block
  // direct public invocation.
  const expected = Deno.env.get("CRON_SECRET");
  if (!expected) {
    anotar("sin_configurar");
    return new Response(
      JSON.stringify({ ok: false, error: "CRON_SECRET not configured" }),
      { status: 500, headers: { "Content-Type": "application/json" } },
    );
  }

  const auth = req.headers.get("authorization") ?? "";
  if (!(await igualEnTiempoConstante(auth, `Bearer ${expected}`))) {
    return new Response(
      JSON.stringify({ ok: false, error: "unauthorized" }),
      { status: 401, headers: { "Content-Type": "application/json" } },
    );
  }

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SB_SECRET_KEY")!
  );

  const now = new Date();
  // Las citas se guardan en hora de Puebla y esta funcion corre en UTC: que dia
  // es alla, y a quien le toca aviso, lo decide recordatorios.ts.
  const { hoy, manana } = fechasEnPuebla(now);

  // 1-day reminders: tomorrow's appointments, never between 22:00 and 8:00 in Puebla
  const { data: oneDayDue, error: oneDayError } = await supabase
    .from("appointments")
    .select("id, buyer_id, seller_id, appointment_date, appointment_start, products_services(titulo)")
    .eq("appointment_date", manana)
    .eq("reminder_1d_sent", false)
    .eq("status", "confirmed");

  // 1-hour reminders: appointments starting in 15-75 minutes, so two runs reach each one
  // Hoy o manana: una cita de las 00:30 se avisa a las 23:30 del dia anterior.
  const { data: oneHourDue, error: oneHourError } = await supabase
    .from("appointments")
    .select("id, buyer_id, seller_id, appointment_date, appointment_start, products_services(titulo)")
    .in("appointment_date", [hoy, manana])
    .eq("reminder_1h_sent", false)
    .eq("status", "confirmed");

  const readErrors = [oneDayError, oneHourError].filter((error) => error !== null);
  for (const error of readErrors) {
    console.error("send-appointment-reminders appointments_select error:", error);
    anotar("leer_citas", error, readErrors.length);
  }

  // Cita por cita, primero el aviso y luego su bandera: la que falla se queda sin
  // marcar para la corrida siguiente y no deja sin aviso a las demas. Marcar sin
  // comprobar el INSERT era perderlo para siempre, porque una cita marcada no
  // vuelve a salir en la consulta.
  let failed = readErrors.length;
  const sent = { reminder_1d_sent: 0, reminder_1h_sent: 0 };
  for (const { cita, marca, repaso, avisos } of recordatoriosPorEnviar(
    { para1d: oneDayDue ?? [], para1h: oneHourDue ?? [] },
    now,
  )) {
    // Si el aviso ya entro y solo fallo su bandera, falta marcarla: repetirlo sonaria
    // otra vez. Cuando no se puede ver, sale igual, porque es peor quedarse sin aviso;
    // menos en el repaso, que podria ser el segundo.
    const { data: yaEstan, error: verError } = await supabase
      .from("notifications")
      .select("id")
      .in("user_id", avisos.map(({ user_id }) => user_id))
      .eq("tipo", avisos[0]!.tipo)
      .eq("data->>appointment_id", cita);
    if (verError) {
      console.error("send-appointment-reminders notifications_select error:", cita, verError);
      if (repaso) {
        failed++;
        anotar("ver_avisos", verError, failed);
        continue;
      }
    }
    const { error: insertError } = yaEstan?.length
      ? { error: null }
      : await supabase.from("notifications").insert(avisos);
    const { error } = insertError
      ? { error: insertError }
      : await supabase.from("appointments").update({ [marca]: true }).eq("id", cita);
    if (error) {
      failed++;
      console.error(`send-appointment-reminders ${insertError ? "insert" : marca} error:`, cita, error);
      anotar(insertError ? "guardar_aviso" : "marcar_cita", error, failed);
    } else {
      sent[marca]++;
    }
  }

  // Un 500 deja el fallo a la vista en las respuestas del cron.
  return new Response(
    JSON.stringify({
      ok: failed === 0,
      reminders_1d: sent.reminder_1d_sent,
      reminders_1h: sent.reminder_1h_sent,
      failed,
    }),
    { status: failed === 0 ? 200 : 500, headers: { "Content-Type": "application/json" } },
  );
}));
