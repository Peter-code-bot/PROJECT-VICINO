// Traduccion de errores a hints del contrato. Modulo puro. Nunca pasa a la
// respuesta el texto de Postgres ni el del proveedor: solo el hint.
import { esHint, HINTS_INTERNOS, HTTP_DE_HINT, HTTP_DE_SQLSTATE } from "./contrato.ts";
import { responder, respuestaOpciones } from "./http.ts";
import { ErrorPagos } from "./tipos.ts";

export { ErrorPagos };

export function errorInterno(): ErrorPagos {
  return new ErrorPagos("error_interno", 500);
}

/**
 * Error de un RPC (PostgREST trae `code` = SQLSTATE y `hint`) -> ErrorPagos.
 * Solo se acepta un hint del contrato cuyo HTTP coincida con el de su
 * SQLSTATE; `42501` sin hint es `no_autorizado`; lo demas, error_interno.
 */
export function traducirErrorRpc(e: { code?: string; hint?: string | null }): ErrorPagos {
  const code = typeof e?.code === "string" ? e.code : "";
  const http = HTTP_DE_SQLSTATE[code];
  if (http === undefined) return errorInterno();
  const hint = e.hint;
  if (hint === null || hint === undefined || hint === "") {
    return code === "42501" ? new ErrorPagos("no_autorizado", 403) : errorInterno();
  }
  if (!esHint(hint) || HTTP_DE_HINT[hint] !== http) return errorInterno();
  return new ErrorPagos(hint, http);
}

/** ErrorPagos -> el HTTP de su hint (los internos salen como error_interno); lo demas -> 500 error_interno. */
export function respuestaDeError(e: unknown): Response {
  if (e instanceof ErrorPagos && esHint(e.codigo) && !HINTS_INTERNOS.includes(e.codigo)) {
    const cuerpo: { ok: false; error: string; datos?: unknown } = { ok: false, error: e.codigo };
    if (e.datos !== undefined) cuerpo.datos = e.datos;
    return responder(HTTP_DE_HINT[e.codigo] as number, cuerpo);
  }
  return responder(500, { ok: false, error: "error_interno" });
}

/**
 * Envoltura comun de los manejadores: CORS previo, solo POST y todo error
 * convertido a su hint (nunca un texto interno).
 */
export function manejador(fn: (req: Request) => Promise<Response>): (req: Request) => Promise<Response> {
  return async (req) => {
    if (req.method === "OPTIONS") return respuestaOpciones();
    if (req.method !== "POST") return respuestaDeError(new ErrorPagos("solicitud_invalida", 400));
    try {
      return await fn(req);
    } catch (e) {
      return respuestaDeError(e);
    }
  };
}
