import * as Sentry from "@sentry/nextjs";
// Directo al archivo: el índice de @vicino/shared trae todos los validadores, y esto lo usa el proxy.
import { textoLegal } from "@vicino/shared/src/constants/privacy";

/** Lo ya avisado en este proceso. */
const avisados = new Set<string>();

/**
 * De los textos que nombra la base, los que esta web no tiene. Avisa al equipo una vez de
 * cada uno: `anunciado` es con tiempo; `vigente`, que hoy ya no se está enseñando.
 */
export function textosQueFaltan<T extends { documento: string; version: string }>(
  textos: readonly T[],
  cuando: "anunciado" | "vigente",
): T[] {
  const faltan = textos.filter(({ documento, version }) => !textoLegal(documento, version));
  for (const { documento, version } of faltan) {
    const clave = `${cuando} ${documento} ${version}`;
    if (avisados.has(clave)) continue;
    avisados.add(clave);
    Sentry.captureMessage(`La base pide un texto legal que esta web no tiene (${cuando})`, {
      level: cuando === "vigente" ? "error" : "warning",
      // Cada proceso avisa por su cuenta: la huella los junta en un solo asunto.
      fingerprint: ["texto-legal-que-falta", cuando, documento, version],
      tags: { documento, version_legal: version },
    });
  }
  return faltan;
}
