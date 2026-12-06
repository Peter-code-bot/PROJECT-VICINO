/**
 * La pista de cuenta de un chat (D9 de openspec/changes/chat-multicuentas/design.md).
 *
 * Al tocar en la bandeja la fila de una cuenta dormida se guarda aqui que
 * cuenta la abre, y se navega a /chat/<chatId> sin id de cuenta en la URL: si
 * lo llevara, quedaria en los registros del servidor junto a la cookie de la
 * activa. La pista solo elige que token usar en este telefono.
 *
 * Vive en sessionStorage: muere con la pestaña y nunca sale del telefono. No
 * hay respaldo en memoria. Sin almacenamiento (Safari con cookies bloqueadas,
 * el render del servidor) no hay pista, y el chat busca la cuenta leyendo la
 * fila con el cliente de cada cuenta guardada.
 */

export const PREFIJO_PISTA = "vicino_chat_cuenta:";

/** El sessionStorage de la pestaña, o null en el servidor. Tocarlo puede lanzar. */
function almacen(): Storage | null {
  return typeof window === "undefined" ? null : window.sessionStorage;
}

export function guardarPista(chatId: string, userId: string): void {
  try {
    almacen()?.setItem(PREFIJO_PISTA + chatId, userId);
  } catch {
    // Sin almacenamiento no hay pista: el chat busca la cuenta por su lado.
  }
}

/** La cuenta que abrio este chat desde la bandeja, o null si no hay pista. */
export function leerPista(chatId: string): string | null {
  try {
    return almacen()?.getItem(PREFIJO_PISTA + chatId) || null;
  } catch {
    return null;
  }
}

export function borrarPista(chatId: string): void {
  try {
    almacen()?.removeItem(PREFIJO_PISTA + chatId);
  } catch {
    // Lo mismo que al guardar: sin almacenamiento no hay pista que borrar.
  }
}
