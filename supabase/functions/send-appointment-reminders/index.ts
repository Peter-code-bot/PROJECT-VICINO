import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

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

Deno.serve(async (req: Request) => {
  // Defense in depth (mirror recompute-rankings/index.ts:25-39): pg_cron drives
  // this every 30 minutes from supabase/migrations/20260531000001_pg_cron_schedules.sql,
  // but reject any request without the shared CRON_SECRET bearer to block
  // direct public invocation.
  const expected = Deno.env.get("CRON_SECRET");
  if (!expected) {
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

  // 1-day reminders: appointments starting in 23-25 hours
  const { data: oneDayDue } = await supabase
    .from("appointments")
    .select("id, buyer_id, seller_id, appointment_date, appointment_start, products_services(titulo)")
    .eq("appointment_date", manana)
    .eq("reminder_1d_sent", false)
    .eq("status", "confirmed");

  // 1-hour reminders: appointments starting in 45-75 minutes
  // Hoy o manana: una cita de las 00:30 se avisa a las 23:30 del dia anterior.
  const { data: oneHourDue } = await supabase
    .from("appointments")
    .select("id, buyer_id, seller_id, appointment_date, appointment_start, products_services(titulo)")
    .in("appointment_date", [hoy, manana])
    .eq("reminder_1h_sent", false)
    .eq("status", "confirmed");

  const { avisos: notifications, marcar1d: update1d, marcar1h: update1h } = recordatoriosPorEnviar(
    { para1d: oneDayDue ?? [], para1h: oneHourDue ?? [] },
    now,
  );

  // Marcar reminder_*_sent sin comprobar el INSERT era perdida permanente y en
  // silencio: esas citas ya no vuelven a entrar en la consulta nunca, el aviso
  // no se envia jamas y la funcion respondia ok:true con los contadores como si
  // hubiera salido. Abortamos sin marcar nada; las banderas siguen en false y la
  // corrida de dentro de 30 minutos recoge las mismas citas.
  if (notifications.length > 0) {
    const { error: insertError } = await supabase
      .from("notifications")
      .insert(notifications);
    if (insertError) {
      console.error("send-appointment-reminders notifications_insert error:", insertError);
      return new Response(
        JSON.stringify({ ok: false, step: "notifications_insert", error: "db_error" }),
        { status: 500, headers: { "Content-Type": "application/json" } },
      );
    }
  }
  if (update1d.length > 0) {
    const { error: flag1dError } = await supabase
      .from("appointments")
      .update({ reminder_1d_sent: true })
      .in("id", update1d);
    if (flag1dError) {
      console.error("send-appointment-reminders flag_1d error:", flag1dError);
      return new Response(
        JSON.stringify({ ok: false, step: "flag_1d", error: "db_error" }),
        { status: 500, headers: { "Content-Type": "application/json" } },
      );
    }
  }
  if (update1h.length > 0) {
    const { error: flag1hError } = await supabase
      .from("appointments")
      .update({ reminder_1h_sent: true })
      .in("id", update1h);
    if (flag1hError) {
      console.error("send-appointment-reminders flag_1h error:", flag1hError);
      return new Response(
        JSON.stringify({ ok: false, step: "flag_1h", error: "db_error" }),
        { status: 500, headers: { "Content-Type": "application/json" } },
      );
    }
  }

  return new Response(
    JSON.stringify({ ok: true, reminders_1d: update1d.length, reminders_1h: update1h.length }),
    { headers: { "Content-Type": "application/json" } }
  );
});
