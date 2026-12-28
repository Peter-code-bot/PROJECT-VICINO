"use client";

import { useEffect, useRef, useState } from "react";
import { chatsDeClientes, masChats, rutaDeChats, unirChats, type ChatDeLista, type PaginaDeChats } from "@/lib/chat/lista-core";
import { NO_LLEGARON_MAS_CHATS } from "@/lib/chat/textos-de-cuenta";
import { traducirError } from "@/lib/errores/traducir";
import { reportarError } from "@/lib/observability/reportar";
import { createClient } from "@/lib/supabase/client";

const textoDelFallo = (error: unknown, op: string) =>
  traducirError(error, NO_LLEGARON_MAS_CHATS, (limpio) => reportarError(limpio, { tags: { feature: "chat", op } }));

/** La lista de /chat en la memoria de sesion: lo que devuelve useSessionData. */
interface ListaEnMemoria<T> {
  data?: T;
  userId: string;
  extend(base: T, value: T, url: string): boolean;
  retry(): Promise<void>;
}

/**
 * «Ver más»: la pagina que sigue de la lista de la cuenta con sesion. Se queda en la
 * memoria de sesion, que desde ahi relee hasta donde ya se ve.
 */
export function useMasChats<T extends PaginaDeChats>({ data, userId, extend, retry }: ListaEnMemoria<T>) {
  const [estado, setEstado] = useState<{ cargando: boolean; error: string | null }>({ cargando: false, error: null });
  // Un segundo toque puede llegar antes de que el boton se apague.
  const enCamino = useRef(false);

  async function verMas(): Promise<void> {
    if (!data?.siguiente || enCamino.current) return;
    enCamino.current = true;
    setEstado({ cargando: true, error: null });
    let error: string | null = null;
    try {
      const pagina = await masChats({ supabase: createClient(), userId }, data.siguiente);
      const visibleChats = unirChats(data.visibleChats, pagina.visibleChats);
      // Si la lista se releyo mientras tanto, esta pagina ya no pega con ella: la memoria la relee hasta aqui.
      if (!extend(data, { ...data, visibleChats, siguiente: pagina.siguiente }, rutaDeChats(visibleChats.length))) await retry();
    } catch (fallo) {
      error = textoDelFallo(fallo, "ver_mas_chats");
    }
    enCamino.current = false;
    setEstado({ cargando: false, error });
  }

  return { ...estado, verMas };
}

interface ChatsLeidos { userId: string; cuales: string; chats: ChatDeLista[]; error: string | null }
/** Lo leido, si es de esa cuenta: lo de otra no cuenta, aunque los clientes sean los mismos. */
const deLaCuenta = (leidos: ChatsLeidos, userId: string): ChatsLeidos =>
  leidos.userId === userId ? leidos : { userId, cuales: "", chats: [], error: null };

/**
 * Los chats donde `userId` les vende a esos clientes, esten o no en la lista: para el
 * filtro por etiqueta mientras la lista no este entera. Se vuelven a pedir con cada
 * lectura nueva de la lista (`lista`). Sin clientes no pide nada.
 */
export function useChatsDeClientes(userId: string, clientes: readonly string[], lista: unknown) {
  const cuales = clientes.join();
  const [ultimos, setLeidos] = useState<ChatsLeidos>({ userId, cuales: "", chats: [], error: null });
  const leidos = deLaCuenta(ultimos, userId);
  const [intento, setIntento] = useState(0);

  useEffect(() => {
    if (cuales === "") return;
    let vigente = true;
    chatsDeClientes({ supabase: createClient(), userId }, cuales.split(",")).then(
      (chats) => { if (vigente) setLeidos({ userId, cuales, chats, error: null }); },
      (fallo: unknown) => {
        const error = textoDelFallo(fallo, "chats_de_una_etiqueta");
        if (vigente) setLeidos((antes) => ({ ...deLaCuenta(antes, userId), cuales, error }));
      },
    );
    return () => { vigente = false; };
  }, [userId, cuales, lista, intento]);

  return {
    chats: cuales === "" ? [] : leidos.chats,
    cargando: leidos.cuales !== cuales && cuales !== "",
    error: leidos.cuales === cuales ? leidos.error : null,
    verMas: () => { setLeidos((antes) => ({ ...antes, cuales: "", error: null })); setIntento((n) => n + 1); },
    quitar: (chatId: string) => setLeidos((antes) => ({ ...antes, chats: antes.chats.filter((chat) => chat.id !== chatId) })),
  };
}
