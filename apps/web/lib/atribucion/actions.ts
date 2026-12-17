"use server";

import { cookies } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { enforce, writeRateLimit } from "@/lib/rate-limit";
import { CAMPAIGN_COOKIE, CAMPAIGN_TTL_SECONDS, campaignCode, campaignClaimTerminal, opaqueId, preparedCampaign } from "./contrato";

/** A visible browser asks for a server timestamp/allowlisted campaign nonce.
 * Neither a query-string timestamp nor client auth metadata can assign an origin. */
export async function rememberCampaign(input: unknown): Promise<void> {
  if (process.env.VICINO_BEHAVIOR_ATTRIBUTION_ENABLED !== "true") return;
  const code = campaignCode(input);
  if (!code) return;
  try {
    const jar = await cookies();
    if (opaqueId(jar.get(CAMPAIGN_COOKIE)?.value)) return;
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    // A logged-in account cannot become a campaign signup.
    if (user) return;
    const { data, error } = await supabase.rpc("preparar_origen_alta", { p_codigo: code });
    if (error) return;
    const prepared = preparedCampaign(data);
    if (!prepared) return;
    const now = Date.now();
    const expires = new Date(Math.min(prepared.expires.getTime(), now + CAMPAIGN_TTL_SECONDS * 1000));
    const maxAge = Math.floor((expires.getTime() - now) / 1000);
    if (maxAge <= 0) return;
    jar.set(CAMPAIGN_COOKIE, prepared.token, {
      httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/",
      expires, maxAge,
    });
  } catch { /* Analytics failure must never prevent entry or signup. */ }
}

/** Runs after verified auth on web and in the shared native WebView.
 * SQL checks canonical account creation, observation before signup, TTL and
 * unique account/nonce. A login never reassigns an existing account. */
export async function claimCampaign(): Promise<void> {
  if (process.env.VICINO_BEHAVIOR_ATTRIBUTION_ENABLED !== "true") return;
  try {
    const jar = await cookies();
    const token = opaqueId(jar.get(CAMPAIGN_COOKIE)?.value);
    if (!token) return; // Absence remains the separate unknown category.
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return;
    const rate = await enforce(writeRateLimit, `write:${user.id}`);
    if (!rate.ok) return;
    const { data, error } = await supabase.rpc("registrar_origen_alta", { p_token: token });
    if (!error && campaignClaimTerminal(data)) jar.delete(CAMPAIGN_COOKIE);
  } catch { /* Leave nonce for a bounded retry on next verified auth/entry. */ }
}
