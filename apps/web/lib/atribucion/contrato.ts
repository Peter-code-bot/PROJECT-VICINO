/** No URLs, OAuth state, user identifiers or free text belong in this contract. */
export const CAMPAIGN_PARAM = "camp";
export const CAMPAIGN_COOKIE = "vicino_campaign_pending";
export const CAMPAIGN_TTL_SECONDS = 7 * 24 * 60 * 60;

export function campaignCode(value: unknown): string | null {
  return typeof value === "string" && /^[A-Za-z0-9_-]{12,64}$/.test(value) ? value : null;
}

export function opaqueId(value: unknown): string | null {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value) ? value : null;
}

export function preparedCampaign(value: unknown): { token: string; expires: Date } | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const token = opaqueId(record.token);
  const expires = typeof record.vence_en === "string" ? new Date(record.vence_en) : null;
  return token && expires && Number.isFinite(expires.getTime()) ? { token, expires } : null;
}

export function inquiryContext(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  return record.estado === "listo" ? opaqueId(record.contexto_id) : null;
}

export function campaignClaimTerminal(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return ["registrado", "repetido", "desconocido"].includes(String(record.estado));
}
