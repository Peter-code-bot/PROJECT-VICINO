// Supabase Edge Function: recompute seller rankings for the current month.
// Triggered by Vercel Cron (apps/web/app/api/cron/recompute-rankings/route.ts)
// which proxies the call with the shared CRON_SECRET. We also accept the call
// directly if Authorization is correct.
//
// Deploy with: supabase functions deploy recompute-rankings
// Set secret with: supabase secrets set CRON_SECRET=<random 32+ chars>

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

function currentPeriodInMexicoCity(): string {
  // en-CA yields ISO-like YYYY-MM-DD; we want YYYY-MM in CDMX.
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Mexico_City",
    year: "numeric",
    month: "2-digit",
  });
  const parts = fmt.formatToParts(new Date());
  const year = parts.find((p) => p.type === "year")?.value ?? "0000";
  const month = parts.find((p) => p.type === "month")?.value ?? "00";
  return `${year}-${month}`;
}

Deno.serve(conAviso("recompute-rankings", async (req, anotar) => {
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
    Deno.env.get("SB_SECRET_KEY")!,
  );

  const period = currentPeriodInMexicoCity();
  const { data, error } = await supabase.rpc("recompute_seller_rankings", {
    p_period: period,
  });

  if (error) {
    console.error("recompute-rankings RPC error:", error);
    anotar("recalcular", error);
    return new Response(
      JSON.stringify({ ok: false, period, error: "rpc_failed" }),
      { status: 500, headers: { "Content-Type": "application/json" } },
    );
  }

  return new Response(
    JSON.stringify({
      ok: true,
      period,
      categories_processed: data,
      computed_at: new Date().toISOString(),
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}));
