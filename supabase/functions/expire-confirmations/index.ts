// Supabase Edge Function: expire stale sale confirmations
// Deploy with: supabase functions deploy expire-confirmations
// Scheduled by supabase/migrations/20260531000001_pg_cron_schedules.sql
// (Vercel Hobby cannot run sub-daily crons, so pg_cron + pg_net drive this
// from within the database every 6 hours.)

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { conAviso } from "../_shared/avisar-a-sentry.ts";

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

Deno.serve(conAviso("expire-confirmations", async (req, anotar) => {
  // Defense in depth (mirror recompute-rankings/index.ts:25-39): even though
  // pg_cron drives this from the same Supabase project, reject any request
  // without the shared CRON_SECRET bearer to block direct public invocation.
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

  const { data, error } = await supabase.rpc("expire_stale_confirmations");

  if (error) {
    console.error("expire-confirmations RPC error:", error);
    anotar("vencer", error);
    return new Response(JSON.stringify({ ok: false, error: "rpc_failed" }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }

  return new Response(
    JSON.stringify({ expired_count: data, timestamp: new Date().toISOString() }),
    {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }
  );
}));
