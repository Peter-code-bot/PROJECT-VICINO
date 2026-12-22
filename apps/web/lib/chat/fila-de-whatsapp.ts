import { cleanDisplayName } from "@vicino/shared";
import type { WhatsAppChatItem } from "@/lib/chat-list-data";
import { etiquetaUltimoMensaje, numeroLegible } from "@/lib/whatsapp/presentacion";
import type { FilaDeChat } from "./fila-de-chat";

/** La fila de una conversacion de WhatsApp: la de un chat mas su ultimo mensaje. */
export interface FilaDeWhatsApp extends FilaDeChat {
  /** El ultimo mensaje, ya convertido en texto para la persona. */
  vistaPrevia: string;
}

/**
 * La fila de una conversacion de WhatsApp del negocio con sesion. Es lo que
 * armaba chat-list.tsx a mano; ahora lo comparten la lista de una cuenta y la
 * bandeja de varias.
 */
export function filaDeWhatsApp(conversacion: WhatsAppChatItem): FilaDeWhatsApp {
  return {
    id: conversacion.id,
    updated_at: conversacion.ultimo_mensaje_at,
    otherUser: {
      id: conversacion.wa_id,
      nombre: conversacion.nombre_perfil ? cleanDisplayName(conversacion.nombre_perfil) : numeroLegible(conversacion.wa_id),
      foto: null,
    },
    unread: conversacion.no_leidos ?? 0,
    productoTitulo: null,
    vistaPrevia: etiquetaUltimoMensaje(conversacion.ultimo_mensaje_texto),
  };
}
