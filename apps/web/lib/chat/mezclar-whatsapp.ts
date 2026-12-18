/**
 * Une los chats de VICINO y las conversaciones de WhatsApp en UNA lista, la
 * mas reciente arriba. Las dos llegan ya ordenadas por fecha (updated_at y
 * ultimo_mensaje_at), asi que basta intercalarlas; sin fecha van al final, y
 * a igual fecha gana el chat de VICINO para que el orden no salte.
 *
 * Sin dependencias de servidor: la usa la lista de /chat, que es de cliente.
 */
export type FilaChat<C, W> = { tipo: "vicino"; chat: C } | { tipo: "whatsapp"; conversacion: W };

export function mezclarPorFecha<C extends { updated_at: string | null }, W extends { ultimo_mensaje_at: string | null }>(
  chats: readonly C[],
  conversaciones: readonly W[],
): FilaChat<C, W>[] {
  const fecha = (valor: string | null) => (valor ? Date.parse(valor) || 0 : 0);
  const filas: FilaChat<C, W>[] = [];
  let i = 0;
  let j = 0;
  while (i < chats.length || j < conversaciones.length) {
    const chat = chats[i];
    const conversacion = conversaciones[j];
    if (chat && (!conversacion || fecha(chat.updated_at) >= fecha(conversacion.ultimo_mensaje_at))) {
      filas.push({ tipo: "vicino", chat });
      i++;
    } else if (conversacion) {
      filas.push({ tipo: "whatsapp", conversacion });
      j++;
    }
  }
  return filas;
}
