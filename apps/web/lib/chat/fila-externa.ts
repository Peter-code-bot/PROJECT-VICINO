import type { RedChatItem } from "@/lib/chat-list-data";
import { NOMBRE_DE_RED, etiquetaUltimoMensajeDeRed, nombreDeContacto, redDe, type Red } from "@/lib/redes/presentacion";
import type { FilaDeChat } from "./fila-de-chat";

/** De donde viene una conversacion que no es un chat de VICINO. */
export type CanalExterno = "whatsapp" | Red;

/**
 * Cuantas se ven de cada red. Con mas, van primero las que tienen algo sin leer,
 * aunque sean viejas, y se completa con las mas recientes. El globo cuenta esas mismas.
 */
export const LIMITE_POR_RED = 100;

/** Su fila en la lista: la de un chat, mas de donde viene y su ultimo mensaje. */
export interface FilaExterna extends FilaDeChat {
  origen: CanalExterno;
  /** El ultimo mensaje, ya convertido en texto para la persona. */
  vistaPrevia: string;
}

interface AspectoDeCanal {
  nombre: string;
  /** Su hilo se abre en `<ruta>/<id>`. */
  ruta: string;
  /** Va en la llave de su fila en la bandeja, para no chocar con un chat. */
  llave: string;
  /** Los colores de su etiqueta. */
  etiqueta: string;
}

export const CANALES_EXTERNOS: Record<CanalExterno, AspectoDeCanal> = {
  whatsapp: {
    nombre: "WhatsApp",
    ruta: "/chat/whatsapp",
    llave: "wa",
    etiqueta: "bg-emerald-600/15 text-emerald-900 dark:text-emerald-300",
  },
  instagram: {
    nombre: NOMBRE_DE_RED.instagram,
    ruta: "/chat/redes",
    llave: "ig",
    etiqueta: "bg-pink-600/15 text-pink-900 dark:text-pink-300",
  },
  messenger: {
    nombre: NOMBRE_DE_RED.messenger,
    ruta: "/chat/redes",
    llave: "ms",
    etiqueta: "bg-blue-600/15 text-blue-900 dark:text-blue-300",
  },
};

/** La fila de una conversacion de Instagram o Messenger. La de WhatsApp: fila-de-whatsapp.ts. */
export function filaDeRed(conversacion: RedChatItem): FilaExterna {
  return {
    id: conversacion.id,
    origen: redDe(conversacion.plataforma),
    updated_at: conversacion.ultimo_mensaje_at,
    otherUser: { id: conversacion.id, nombre: nombreDeContacto(conversacion), foto: null },
    unread: conversacion.no_leidos,
    productoTitulo: null,
    vistaPrevia: etiquetaUltimoMensajeDeRed(conversacion.ultimo_mensaje_texto),
  };
}
