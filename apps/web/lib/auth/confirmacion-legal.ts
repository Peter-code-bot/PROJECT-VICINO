import { z } from "zod";
import type { DocumentoLegal } from "@vicino/shared";
import { destinoAutenticadoSeguro } from "./destino-seguro";
import { esRutaLegal } from "../navigation/rutas-legales";
import { textosQueFaltan } from "../legal/textos-que-faltan";

/** Lo que contesta estado_confirmacion_legal, tal cual: qué vale hoy y qué ha confirmado la persona. */
export const estadoEnLaBaseSchema = z.object({
  confirmed: z.boolean(),
  documents: z.array(z.object({ documento: z.enum(["terminos", "aviso"]), version: z.string().min(1), confirmada: z.boolean() })).length(2),
}).superRefine((state, ctx) => {
  if (new Set(state.documents.map(doc => doc.documento)).size !== 2
    || state.confirmed !== state.documents.every(doc => doc.confirmada)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Estado de confirmación legal inválido." });
  }
});
export type EstadoEnLaBase = z.infer<typeof estadoEnLaBaseSchema>;

/**
 * Lo mismo, para decidir si alguien pasa.
 *
 * Si la base pide un texto que esta web no tiene, no se detiene a nadie: no hay qué
 * enseñarle. Tampoco se guarda nada, porque la base solo recibe las versiones vigentes y
 * esa no la ha visto. Se le pide cuando la web la traiga.
 */
export const legalStateSchema = estadoEnLaBaseSchema.transform((estado) =>
  textosQueFaltan(estado.documents, "vigente").length > 0 ? { ...estado, confirmed: true } : estado);

/** La versión que hay que enseñar de cada documento, o null si esta web no tiene alguna. */
export function versionesPorConfirmar(estado: EstadoEnLaBase): Record<DocumentoLegal, string> | null {
  if (textosQueFaltan(estado.documents, "vigente").length > 0) return null;
  const version = (documento: DocumentoLegal) => estado.documents.find((doc) => doc.documento === documento)?.version ?? "";
  return { terminos: version("terminos"), aviso: version("aviso") };
}

export function rutaConfirmacionCuenta(next: unknown): string {
  const destino = destinoAutenticadoSeguro(next);
  return `/confirmar-cuenta?next=${encodeURIComponent(destino.startsWith("/confirmar-cuenta") ? "/" : destino)}`;
}

/** A valid session with no acknowledgement can still reach these routes. */
export function exentaDeConfirmacionLegal(ruta: string): boolean {
  const path = ruta.split(/[?#]/, 1)[0] ?? "/";
  return esRutaLegal(path) || ["/confirmar-cuenta", "/segundo-factor", "/auth", "/callback", "/forgot-password", "/reset-password", "/logout", "/cuenta-eliminada", "/centro-de-ayuda"]
    .some(base => path === base || path.startsWith(`${base}/`));
}
