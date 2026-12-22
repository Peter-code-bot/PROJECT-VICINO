/**
 * Cursor de las dos listas del mando que la base pagina por el par (fecha, user_id): los asistentes de un evento
 * (asistentes_de_evento, del mas viejo al mas nuevo) y los vetados de una comunidad (vetados_de_comunidad, del
 * mas nuevo al mas viejo). La base compara el par en tupla, asi que dos filas de la misma fecha en el borde de
 * una pagina salen las dos, una vez.
 */

/** El par de la ultima fila de una pagina, tal cual lo devolvio la base. */
export interface CursorPersona {
  /** created_at o vetado_at EXACTAMENTE como llego: pasar por Date perderia los microsegundos. */
  desde: string;
  user_id: string;
}

/**
 * Cursor de la siguiente pagina: solo si la pagina vino llena. Se calcula sobre las filas como las dio la base,
 * antes de transformarlas, y devuelve una copia del par de la ultima.
 */
export function siguienteCursorPersona<T extends { user_id: string }>(
  filas: ReadonlyArray<T>,
  pagina: number,
  fecha: (fila: T) => string,
): CursorPersona | null {
  const ultima = filas[filas.length - 1];
  if (!ultima || filas.length < pagina) return null;
  return { desde: fecha(ultima), user_id: ultima.user_id };
}

/** Une una pagina nueva sin repetir a nadie (por si la lista cambio entre pedidos); lo que ya estaba se queda. */
export function unirPorPersona<T extends { user_id: string }>(actual: ReadonlyArray<T>, nuevos: ReadonlyArray<T>): T[] {
  const vistos = new Set(actual.map((f) => f.user_id));
  return [...actual, ...nuevos.filter((f) => !vistos.has(f.user_id))];
}
