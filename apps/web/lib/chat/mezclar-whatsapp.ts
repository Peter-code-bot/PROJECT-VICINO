/**
 * Une los chats de VICINO y las conversaciones de WhatsApp, Instagram y
 * Messenger en UNA lista, la mas reciente arriba. Los chats llegan ya ordenados
 * por fecha; las conversaciones, una red tras otra. Sin fecha van al final, y a
 * igual fecha gana el chat de VICINO para que el orden no salte.
 *
 * Sin dependencias de servidor: la usa la lista de /chat, que es de cliente.
 */
export type FilaChat<C, W> = { tipo: "vicino"; chat: C } | { tipo: "externa"; conversacion: W };

export function mezclarPorFecha<C extends { updated_at: string | null }, W extends { updated_at: string | null }>(
  chats: readonly C[],
  externas: readonly W[],
): FilaChat<C, W>[] {
  const fecha = (valor: string | null) => (valor ? Date.parse(valor) || 0 : 0);
  const conversaciones = [...externas].sort((a, b) => fecha(b.updated_at) - fecha(a.updated_at));
  const filas: FilaChat<C, W>[] = [];
  let i = 0;
  let j = 0;
  while (i < chats.length || j < conversaciones.length) {
    const chat = chats[i];
    const conversacion = conversaciones[j];
    if (chat && (!conversacion || fecha(chat.updated_at) >= fecha(conversacion.updated_at))) {
      filas.push({ tipo: "vicino", chat });
      i++;
    } else if (conversacion) {
      filas.push({ tipo: "externa", conversacion });
      j++;
    }
  }
  return filas;
}
