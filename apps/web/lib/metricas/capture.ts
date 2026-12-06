"use client";

import { z } from "zod";
import { behaviorEventSchema, type BehaviorSurface } from "@vicino/shared";
import { createClient } from "@/lib/supabase/client";
import { behaviorCaptureEnabled } from "./flags";

const SESSION_KEY = "vicino:behavior-session:v1";
const sessionSchema = z.object({ habilitada: z.boolean(), sesion_id: z.string().uuid().nullable(), vence_en: z.string().datetime({ offset: true }).nullable() }).strict();
const storedSessionSchema = z.object({ sesion_id: z.string().uuid(), vence_en: z.string().datetime({ offset: true }) }).strict();
const acknowledgementSchema = z.object({ capturado: z.boolean(), motivo: z.string().max(60), exposicion_id: z.string().uuid().nullable().optional() }).strict();
let pendingSession: { publication: string; request: Promise<string | null> } | undefined;
let actor: string | null | undefined;
let generation = 0;
let observedAuth = false;
let queued = 0;
type Exposure = { id: string; session: string };
type ExploreNavigation = { publication: string; surface: BehaviorSurface; exposure: Promise<Exposure | null>; expires: number };
const exposures = new Map<string, Exposure>();
const pendingExposures = new Map<string, Promise<Exposure | null>>();
const accountListeners = new Set<() => void>();
let navigation: ExploreNavigation | undefined;

function removeStorage(key: string) { try { sessionStorage.removeItem(key); } catch { /* optional storage */ } }
function reset() {
  generation++;
  pendingSession = undefined;
  exposures.clear();
  pendingExposures.clear();
  removeStorage(SESSION_KEY);
  navigation = undefined;
  for (const listener of accountListeners) listener();
}

function updateActor(nextActor: string | null) {
  const changed = actor !== undefined && actor !== nextActor;
  actor = nextActor;
  if (changed) reset();
}

function observeAuth(client = createClient()) {
  if (observedAuth) return;
  observedAuth = true;
  client.auth.onAuthStateChange((_event, session) => updateActor(session?.user.id ?? null));
}

export function observeBehaviorAccount(listener: () => void) {
  observeAuth();
  accountListeners.add(listener);
  return () => { accountListeners.delete(listener); };
}

async function sessionId(publication: string): Promise<string | null> {
  if (!behaviorCaptureEnabled()) return null;
  const client = createClient();
  observeAuth(client);
  const currentGeneration = generation;
  // Share accepted sessions within the tab. A denial applies to the listing
  // that requested the session, so another listing can still be eligible.
  while (pendingSession) {
    const pending = pendingSession;
    const session = await pending.request;
    if (currentGeneration !== generation) return null;
    if (session || pending.publication === publication) return session;
  }
  const request = (async () => {
    const { data: auth, error } = await client.auth.getUser();
    // Verification/external-account policy belongs to the database and covers
    // phone-verified accounts as well as email-verified accounts.
    if (error || !auth.user) return null;
    if (currentGeneration !== generation) return null;
    updateActor(auth.user.id);
    if (currentGeneration !== generation) return null;
    let previous: string | undefined;
    try {
      const saved = storedSessionSchema.safeParse(JSON.parse(sessionStorage.getItem(SESSION_KEY) ?? "null"));
      if (saved.success && Date.parse(saved.data.vence_en) > Date.now()) previous = saved.data.sesion_id;
    } catch { /* start a new verified session */ }
    const result = await client.rpc("iniciar_sesion_metricas", { p_publicacion_id: publication, p_sesion_id: previous });
    const parsed = sessionSchema.safeParse(result.data);
    if (result.error || !parsed.success || !parsed.data.habilitada || !parsed.data.sesion_id || !parsed.data.vence_en || currentGeneration !== generation) return null;
    try { sessionStorage.setItem(SESSION_KEY, JSON.stringify({ sesion_id: parsed.data.sesion_id, vence_en: parsed.data.vence_en })); } catch { /* server still deduplicates */ }
    return parsed.data.sesion_id;
  })().catch(() => null).finally(() => { if (currentGeneration === generation) pendingSession = undefined; });
  pendingSession = { publication, request };
  return request;
}

/** At most twenty transient requests, no durable queue or raw browsing data. */
async function captureBehavior(event: "explore_impression" | "listing_open", publication: string, surface: BehaviorSurface, eventId: string, origin?: Promise<Exposure | null>): Promise<Exposure | null> {
  if (!behaviorCaptureEnabled() || queued >= 20 || document.visibilityState !== "visible") return null;
  queued++;
  const currentGeneration = generation;
  try {
    const exposure = origin ? await origin : null;
    if (currentGeneration !== generation || document.visibilityState !== "visible") return null;
    const session = await sessionId(publication);
    if (!session || currentGeneration !== generation || document.visibilityState !== "visible") return null;
    const exposureId = exposure?.session === session ? exposure.id : null;
    if (event === "listing_open" && !exposureId) surface = "detalle";
    const input = behaviorEventSchema.safeParse({ p_evento: event, p_publicacion_id: publication, p_superficie: surface, p_evento_id: eventId, p_sesion_id: session, p_exposicion_id: exposureId, p_version: 1 });
    if (!input.success) return null;
    const { data, error } = await createClient().rpc("registrar_evento_comportamiento", input.data);
    const ack = acknowledgementSchema.safeParse(data);
    if (error || !ack.success || !ack.data.capturado || generation !== currentGeneration) return null;
    if (event !== "explore_impression" || !ack.data.exposicion_id) return null;
    const canonical = { id: ack.data.exposicion_id, session };
    exposures.set(`${surface}:${publication}`, canonical);
    return canonical;
  } catch { return null; }
  finally { queued--; }
}

export function recordExploreImpression(publication: string, surface: BehaviorSurface, id: string): void {
  const key = `${surface}:${publication}`;
  // Two copies of a card share the outstanding exposure, including a click
  // immediately after eligibility while its acknowledgement is still pending.
  if (pendingExposures.has(key)) return;
  const promise = captureBehavior("explore_impression", publication, surface, id);
  pendingExposures.set(key, promise);
  void promise.finally(() => { if (pendingExposures.get(key) === promise) pendingExposures.delete(key); });
}

export function rememberExploreNavigation(publication: string, surface?: BehaviorSurface) {
  if (!behaviorCaptureEnabled()) return;
  navigation = undefined;
  if (!surface) return;
  const key = `${surface}:${publication}`;
  const exposure = pendingExposures.get(key) ?? Promise.resolve(exposures.get(key) ?? null);
  navigation = { publication, surface, exposure, expires: Date.now() + 30_000 };
}

export function recordListingOpen(publication: string) {
  const origin = navigation;
  navigation = undefined;
  const linked = origin?.publication === publication && origin.expires >= Date.now() ? origin : undefined;
  void captureBehavior("listing_open", publication, linked?.surface ?? "detalle", crypto.randomUUID(), linked?.exposure);
}
