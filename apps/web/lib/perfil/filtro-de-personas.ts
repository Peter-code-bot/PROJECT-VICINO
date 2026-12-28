import { publicProfileSearchFilter, quotedFilterValue } from "@vicino/shared";

/** El ID de usuario que pudo escribir la persona, sin la @; null si el texto no puede ser uno. */
function idEscrito(texto: string): string | null {
  return /^@?([a-z0-9_]{3,30})$/i.exec(texto.trim())?.[1] ?? null;
}

/**
 * Filtro .or() de PostgREST para buscar personas: por el nombre que se ve o por el
 * principio de su ID de usuario. Con la @ delante solo se busca el ID.
 */
export function filtroDePersonas(texto: string): string {
  const id = idEscrito(texto);
  if (!id) return publicProfileSearchFilter(texto);
  const porId = `username.imatch.${quotedFilterValue(`^${id}`)}`;
  return texto.trim().startsWith("@") ? porId : `${publicProfileSearchFilter(texto)},${porId}`;
}

/** Si lo que se escribió es justo ese ID. */
export function esSuId(texto: string, username: string | null): boolean {
  return username !== null && idEscrito(texto)?.toLowerCase() === username.toLowerCase();
}
