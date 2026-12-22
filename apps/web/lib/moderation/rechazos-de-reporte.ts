/**
 * Lo que la base rechaza a propósito al guardar un reporte, por su código: qué
 * contesta /api/reports y con qué texto llega de la base.
 *
 * No son fallos: sentry.server.config.ts no los manda a Sentry, donde quedaría
 * quién reportó, qué y por qué. El texto va entero, para no callar otro error que
 * lo cite.
 */
interface RechazoDeReporte {
  status: number;
  error: string;
  enLaBase: RegExp;
}

export const RECHAZOS_DE_REPORTE: Readonly<Record<string, RechazoDeReporte>> = {
  "23505": {
    status: 409,
    error: "Ya reportaste este contenido. Lo revisaremos pronto.",
    enLaBase: /^duplicate key value violates unique constraint "reports_reporter_target_\w*unique"$/,
  },
  PT403: {
    status: 403,
    error: "No puedes reportar tu propio contenido.",
    enLaBase: /^No puedes reportar tu propio contenido\.$/,
  },
  PT404: {
    status: 404,
    error: "El contenido reportado no existe o fue eliminado.",
    enLaBase: /^El contenido reportado no existe o fue eliminado\.$/,
  },
  PT429: {
    status: 429,
    error: "Has enviado demasiados reportes. Espera un momento e intenta de nuevo.",
    enLaBase: /^Has enviado demasiados reportes\. Espera un momento e intenta de nuevo\.$/,
  },
};
