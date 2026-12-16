import { TOKEN_INVITACION_RE } from "@vicino/shared";

// Mismo origen que lib/navigation/url-perfil-vendedor.ts (alli no se exporta).
const ORIGEN_PUBLICO = process.env.NEXT_PUBLIC_SITE_URL ?? "https://vicinomarket.com";

export type EstadoInvitacion = "vigente" | "caducada" | "revocada" | "agotada";

/** Misma regla que tokenInvitacionSchema: recorta, minusculas y 64 hex. */
export function normalizarTokenInvitacion(valor: string): string | null {
  const token = valor.trim().toLowerCase();
  return TOKEN_INVITACION_RE.test(token) ? token : null;
}

export function enlaceInvitacion(token: string): string {
  return new URL(`/comunidades/unirse/${encodeURIComponent(token)}`, ORIGEN_PUBLICO).href;
}

export function enlaceWhatsApp(texto: string): string {
  return `https://wa.me/?text=${encodeURIComponent(texto)}`;
}

export function textoInvitacion(nombre: string, enlace: string): string {
  return `Te invito a la comunidad "${nombre}" en VICINO: ${enlace}`;
}

/**
 * Como vista_invitacion_comunidad: revocada, luego caducada (expira_at <= now),
 * luego agotada (usos >= max_usos).
 */
export function estadoDeInvitacion(
  i: { expira_at: string; revocada_at: string | null; max_usos: number | null; usos: number },
  ahora: Date,
): EstadoInvitacion {
  if (i.revocada_at !== null) return "revocada";
  if (Date.parse(i.expira_at) <= ahora.getTime()) return "caducada";
  if (i.max_usos !== null && i.usos >= i.max_usos) return "agotada";
  return "vigente";
}
