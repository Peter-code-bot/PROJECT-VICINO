import { TRUST_LEVELS, type TrustLevel } from "@vicino/shared";

/** Lo que hace falta leer de `profiles` para saber qué insignias lleva una cuenta. */
export interface CuentaConConfianza {
  is_verified?: boolean | null;
  trust_level?: string | null;
  trust_points?: number | null;
}

export interface Confianza {
  /** El equipo revisó su identificación y la aprobó. Solo esto se llama «Verificado». */
  verificada: boolean;
  /** Lo que ha ganado con actividad. Su nombre en pantalla es `TRUST_LEVELS[nivel].label`. */
  nivel: TrustLevel;
}

const DE_MAS_A_MENOS = (Object.keys(TRUST_LEVELS) as TrustLevel[]).sort(
  (a, b) => TRUST_LEVELS[b].minPoints - TRUST_LEVELS[a].minPoints,
);

export function esNivel(valor: unknown): valor is TrustLevel {
  return typeof valor === "string" && Object.hasOwn(TRUST_LEVELS, valor);
}

/** El nivel que toca con esos puntos. */
export function nivelPorPuntos(puntos: number): TrustLevel {
  return DE_MAS_A_MENOS.find((nivel) => puntos >= TRUST_LEVELS[nivel].minPoints) ?? "nuevo";
}

/**
 * Traduce lo guardado en `profiles` a lo que se enseña. Es el único sitio de la
 * web que compara el valor `verificado` de `trust_level`: ahí es el nivel
 * «Activo», y no dice nada de la identidad.
 *
 * Aprobar una identidad también puede dejar ese valor guardado, tenga la cuenta
 * los puntos que tenga. Por eso, si es el que hay, mandan los puntos; y si no se
 * leyeron, de una cuenta con la identidad aprobada no se afirma que ya vendió.
 */
export function leerConfianza(cuenta: CuentaConConfianza | null | undefined): Confianza {
  const verificada = cuenta?.is_verified === true;
  const guardado = esNivel(cuenta?.trust_level) ? cuenta.trust_level : null;
  if (guardado && guardado !== "verificado") return { verificada, nivel: guardado };
  if (typeof cuenta?.trust_points === "number") return { verificada, nivel: nivelPorPuntos(cuenta.trust_points) };
  return { verificada, nivel: guardado && !verificada ? guardado : "nuevo" };
}
