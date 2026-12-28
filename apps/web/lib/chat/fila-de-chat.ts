import { cleanDisplayName, publicProfileName } from "@vicino/shared";
import type { FichaDeCliente } from "./ficha-de-cliente";
import type { ChatDeLista } from "./lista-core";

/** Lo que pinta una fila de la lista de chats (lo que recibe ChatItemCard). */
export interface FilaDeChat {
  id: string;
  // Nulable en la base (DEFAULT now()).
  updated_at: string | null;
  otherUser: { id: string; nombre: string; foto: string | null } | null;
  unread: number;
  productoTitulo: string | null;
  /** El ultimo mensaje, ya en texto. Las de WhatsApp no lo traen: el suyo va en `vistaPrevia`. */
  ultimoMensaje?: string | null;
  /** Las que quien vende le puso a este cliente; solo las ve esa persona. */
  etiquetas?: string[];
}

/** El id de quien compra, si en ese chat vende `userId`; si no, null. */
export function clienteDelChat(chat: Pick<ChatDeLista, "comprador" | "vendedor">, userId: string): string | null {
  const vendedor = Array.isArray(chat.vendedor) ? chat.vendedor[0] : chat.vendedor;
  const comprador = Array.isArray(chat.comprador) ? chat.comprador[0] : chat.comprador;
  return vendedor?.id === userId ? comprador?.id ?? null : null;
}

/** Los chats de `userId`, cada uno con las etiquetas que esa cuenta le puso a su cliente. */
export function conSusEtiquetas(chats: readonly ChatDeLista[], userId: string, fichas: ReadonlyMap<string, FichaDeCliente>): ChatDeLista[] {
  return chats.map((chat) => {
    const etiquetas = fichas.get(clienteDelChat(chat, userId) ?? "")?.etiquetas;
    return etiquetas ? { ...chat, etiquetas } : chat;
  });
}

/**
 * La fila de un chat vista por `userId`: quien es el otro lado, cuantos no
 * leidos hay para este usuario, el titulo del ultimo producto y el ultimo mensaje. Es lo que
 * armaba chat-list.tsx a mano; ahora lo comparten la lista de una cuenta y la
 * bandeja de varias.
 */
export function filaDeChat(chat: ChatDeLista, userId: string): FilaDeChat {
  const compradorProfile = Array.isArray(chat.comprador) ? chat.comprador[0] : chat.comprador;
  const vendedorProfile = Array.isArray(chat.vendedor) ? chat.vendedor[0] : chat.vendedor;
  const isBuyer = compradorProfile?.id === userId;
  const otherProfile = isBuyer ? vendedorProfile : compradorProfile;
  const unread = isBuyer ? chat.no_leidos_comprador : chat.no_leidos_vendedor;
  const producto = Array.isArray(chat.ultimo_producto)
    ? chat.ultimo_producto[0]
    : chat.ultimo_producto;

  return {
    id: chat.id,
    updated_at: chat.updated_at,
    otherUser: otherProfile
      ? { id: otherProfile.id, nombre: cleanDisplayName(publicProfileName(otherProfile)), foto: otherProfile.foto }
      : null,
    unread: unread ?? 0,
    productoTitulo: producto?.titulo ?? null,
    ultimoMensaje: chat.ultimo_mensaje,
    ...(chat.etiquetas && { etiquetas: chat.etiquetas }),
  };
}
